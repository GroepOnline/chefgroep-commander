import { spawn } from 'node:child_process';
import { createJob, createRunResult, newId } from '../../protocol/src/index.js';
import { AffinityError, assertDeviceAffinity, pickAddress } from './address.js';
import { getLocalIdentity, IdentityError } from './identity.js';
import { OutputRing } from './ring.js';
import { SessionStore } from './session.js';
import { evaluateWait } from './wait.js';
import { Policy } from '../../policy/src/index.js';
import { RuntimeLedgerAdapter } from './runtime-ledger.js';
import { AuditStore, resolveAuditDbPath } from '../../audit/src/index.js';
import { appendRunAudit } from './run-audit.js';

const SHELL_BASENAMES = new Set([
  'sh',
  'bash',
  'rbash',
  'dash',
  'zsh',
  'ksh',
  'ksh93',
  'mksh',
  'ash',
  'hush',
  'yash',
  'posh',
  'csh',
  'tcsh',
  'fish',
  'cmd',
  'powershell',
  'pwsh',
  'yash',
  'osh',
  'oil',
  'nu',
  'elvish',
  'ion',
  'xonsh',
  'rc',
]);
// Commands whose every successful invocation reaches a shell (or a
// shell-capable REPL): su-style identity shells, terminal multiplexers and
// emulators whose default target is a shell, tools that run their operand
// through `sh -c` (watch, script, parallel), and debuggers whose operand is
// either a launched program or an interactive session with a shell command.
// Their operand cannot downgrade an invocation to ordinary argv exec.
const SHELL_MEDIATED = new Set([
  'su',
  'sudoedit',
  'newgrp',
  'sg',
  'login',
  'newrole',
  'script',
  'watch',
  'parallel',
  'tmux',
  'screen',
  'zellij',
  'gdb',
  'lldb',
  'wezterm',
]);
const SHELL_WRAPPERS = new Set([
  'env',
  'busybox',
  'toybox',
  'nohup',
  'timeout',
  'nice',
  'time',
  'setsid',
  'sudo',
  'doas',
  'pkexec',
  'run0',
  'runuser',
  'chroot',
  'xargs',
  'taskset',
  'chrt',
  'ionice',
  'flock',
  'prlimit',
  'setpriv',
  'capsh',
  'setarch',
  'strace',
  'ltrace',
  'nsenter',
  'unshare',
  'start-stop-daemon',
  'ssh-agent',
  'sshpass',
  'dbus-run-session',
  'dbus-launch',
  'envdir',
  'envuidgid',
  'setuidgid',
  'setlock',
  'softlimit',
  'chpst',
  'pgrphack',
  'dtach',
  'abduco',
  'numactl',
  'cpulimit',
  'trickle',
  'schedtool',
  'stdbuf',
  'eatmydata',
  'fakeroot',
  'runcon',
  'catchsegv',
  'xterm',
  'urxvt',
  'rxvt',
  'st',
  'alacritty',
  'kitty',
  'konsole',
  'gnome-terminal',
  'foot',
  'ghostty',
  'systemd-run',
  'systemd-nspawn',
  'bwrap',
  'firejail',
  'nsjail',
  'valgrind',
  'proot',
  'fakechroot',
  'qemu-x86_64',
  'qemu-i386',
  'qemu-aarch64',
  'qemu-arm',
  'qemu-riscv64',
  'qemu-mips',
  'qemu-ppc',
  'qemu-s390x',
  'qemu-sparc',
  's6-envdir',
  's6-envuidgid',
  's6-setuidgid',
  's6-setlock',
  's6-softlimit',
  's6-applyuidgid',
  's6-setsid',
  'ldso',
]);
const AMBIGUOUS_DISPATCH = Symbol('ambiguous wrapper command');

// Arch names double as setarch's optional leading operand and as its alias
// executables (linux32, uname26, i386, ...). 'sh' is a real arch name.
const SETARCH_ARCHES = new Set([
  'uname26',
  'linux32',
  'linux64',
  'i386',
  'i486',
  'i586',
  'i686',
  'athlon',
  'x86_64',
  'amd64',
  'ia32',
  'ia64',
  'alpha',
  'arc',
  'arm',
  'armeb',
  'armv7l',
  'aarch64',
  'arm64',
  'avr32',
  'bfin',
  'c6x',
  'cris',
  'frv',
  'h8300',
  'hexagon',
  'loongarch64',
  'm32r',
  'm68k',
  'metag',
  'microblaze',
  'mips',
  'mips32',
  'mips64',
  'mn10300',
  'nios2',
  'openrisc',
  'parisc',
  'parisc64',
  'ppc',
  'ppc32',
  'ppc64',
  'ppc64le',
  'riscv',
  'riscv32',
  'riscv64',
  's390',
  's390x',
  'score',
  'sh',
  'sh64',
  'sparc',
  'sparc32',
  'sparc32bash',
  'sparc64',
  'tile',
  'tilegx',
  'unicore32',
  'x32',
  'xtensa',
]);
// Executable basenames that resolve to a wrapper in the table. Dynamic
// loaders (ld.so, ld-linux, ld-musl, ld64, dyld) match by pattern instead.
const WRAPPER_ALIASES = new Map([
  ['bubblewrap', 'bwrap'],
  ...[...SETARCH_ARCHES].map((arch) => [arch, 'setarch']),
]);
const LOADER_BASENAME = /^(?:ld\.so|ld-|ld64\.so|dyld)/;
// Tools that reach a shell through an argv token rather than a leading
// command operand: find's -exec family, tar's exec actions, ip's netns exec
// and man's pager selection. Exact tokens and attached-value prefixes.
const ARGV_SHELL_TOKENS = new Map([
  ['find', { tokens: new Set(['-exec', '-execdir', '-ok', '-okdir']) }],
  [
    'tar',
    { tokens: new Set(['--to-command']), prefixes: ['--to-command=', '--checkpoint-action=exec'] },
  ],
  ['ip', { tokens: new Set(['exec']) }],
  [
    'man',
    {
      tokens: new Set(['-P', '--pager', '-H', '--html']),
      prefixes: ['-P', '--pager=', '-H', '--html='],
    },
  ],
]);
// Wrappers whose operands are consumed before the command operand.
const WRAPPER_POSITIONALS = {
  taskset: 1, // MASK|PID
  chrt: 1, // PRIO|PID
  flock: 1, // FILE|FD
  chroot: 1, // NEWROOT
  envdir: 1, // DIR
  envuidgid: 1, // ACCOUNT
  setuidgid: 1, // ACCOUNT
  setlock: 1, // FILE
  dtach: 1, // SOCKET
  abduco: 1, // NAME
  's6-envdir': 1, // DIR
  's6-envuidgid': 1, // ACCOUNT
  's6-setuidgid': 1, // ACCOUNT
  's6-setlock': 1, // FILE
};
// Wrappers that default to a shell when no command operand survives parsing.
const WRAPPER_MISSING_AMBIGUOUS = new Set([
  'sudo',
  'nohup',
  'timeout',
  'setsid',
  'doas',
  'capsh',
  'chroot',
  'runuser',
  'nsenter',
  'unshare',
  'proot',
  'run0',
  'fakeroot',
  'dtach',
  'abduco',
  'xterm',
  'urxvt',
  'rxvt',
  'st',
  'alacritty',
  'kitty',
  'konsole',
  'gnome-terminal',
  'foot',
  'ghostty',
  'systemd-nspawn',
  'firejail',
]);

function wrapperOptions({ flags = [], values = [], optional = [], dynamic = [] }) {
  return new Map([
    ...flags.map((name) => [name, 'flag']),
    ...values.map((name) => [name, 'value']),
    ...optional.map((name) => [name, 'optional']),
    ...dynamic.map((name) => [name, 'dynamic']),
  ]);
}

// Explicit option arity prevents an unknown flag from hiding the command.
// Unsupported platform extensions/abbreviations require process.shell.
const WRAPPER_OPTIONS = {
  env: wrapperOptions({
    flags: [
      '-i',
      '-0',
      '-v',
      '--ignore-environment',
      '--null',
      '--debug',
      '--list-signal-handling',
      '--help',
      '--version',
    ],
    values: ['-u', '--unset', '-C', '--chdir'],
    optional: ['--block-signal', '--default-signal', '--ignore-signal'],
    // Split strings support quoting, escapes and environment expansion;
    // argv0 can select a different busybox applet. Neither has a static
    // command boundary that this argv classifier can safely infer.
    dynamic: ['-S', '--split-string', '-a', '--argv0'],
  }),
  busybox: wrapperOptions({ flags: ['--help', '--list', '--list-full'] }),
  nohup: wrapperOptions({ flags: ['--help', '--version'] }),
  timeout: wrapperOptions({
    flags: ['-v', '--verbose', '--foreground', '--preserve-status', '--help', '--version'],
    values: ['-s', '--signal', '-k', '--kill-after'],
  }),
  nice: wrapperOptions({
    flags: ['--help', '--version'],
    values: ['-n', '--adjustment'],
  }),
  setsid: wrapperOptions({
    flags: ['-c', '--ctty', '-f', '--fork', '-w', '--wait', '-h', '--help', '-V', '--version'],
  }),
  sudo: wrapperOptions({
    flags: [
      '-A',
      '--askpass',
      '-B',
      '--bell',
      '-b',
      '--background',
      '-E',
      '-H',
      '--set-home',
      '-K',
      '--remove-timestamp',
      '-k',
      '--reset-timestamp',
      '-l',
      '--list',
      '-N',
      '--no-update',
      '-n',
      '--non-interactive',
      '-P',
      '--preserve-groups',
      '-S',
      '--stdin',
      '-V',
      '--version',
      '-v',
      '--validate',
      '--help',
    ],
    values: [
      '-a',
      '--auth-type',
      '-C',
      '--close-from',
      '-c',
      '--login-class',
      '-D',
      '--chdir',
      '-g',
      '--group',
      '-h',
      '--host',
      '-p',
      '--prompt',
      '-R',
      '--chroot',
      '-r',
      '--role',
      '-T',
      '--command-timeout',
      '-t',
      '--type',
      '-U',
      '--other-user',
      '-u',
      '--user',
    ],
    optional: ['--preserve-env'],
    // Edit mode selects a program from configuration/environment rather
    // than the command operand, just as shell/login mode selects a shell.
    dynamic: ['-s', '--shell', '-i', '--login', '-e', '--edit'],
  }),
  xargs: wrapperOptions({
    flags: [
      '-0',
      '--null',
      '-o',
      '--open-tty',
      '-p',
      '--interactive',
      '-r',
      '--no-run-if-empty',
      '-t',
      '--verbose',
      '-x',
      '--exit',
      '--show-limits',
      '--help',
      '--version',
    ],
    values: [
      '-a',
      '--arg-file',
      '-d',
      '--delimiter',
      '-E',
      '-L',
      '-n',
      '--max-args',
      '-P',
      '--max-procs',
      '-s',
      '--max-chars',
      '--process-slot-var',
    ],
    // Optional values must be attached: `-l sh` dispatches sh, not -c.
    optional: ['-e', '--eof', '-l', '--max-lines'],
    // Replacement can change a nested launcher's command or options.
    dynamic: ['-I', '-i', '--replace'],
  }),
  toybox: wrapperOptions({ flags: ['-h', '--help', '--version', '--list'] }),
  time: wrapperOptions({
    flags: [
      '-v',
      '--verbose',
      '-q',
      '--quiet',
      '-p',
      '--portability',
      '-a',
      '--append',
      '-V',
      '--version',
      '--help',
    ],
    values: ['-f', '--format', '-o', '--output'],
  }),
  taskset: wrapperOptions({
    flags: [
      '-a',
      '--all-tasks',
      '-p',
      '--pid',
      '-c',
      '--cpu-list',
      '-h',
      '--help',
      '-V',
      '--version',
    ],
  }),
  chrt: wrapperOptions({
    flags: [
      '-b',
      '--batch',
      '-d',
      '--deadline',
      '-f',
      '--fifo',
      '-i',
      '--idle',
      '-o',
      '--other',
      '-r',
      '--rr',
      '-R',
      '--reset-on-fork',
      '-a',
      '--all-tasks',
      '-m',
      '--max',
      '-p',
      '--pid',
      '-v',
      '--verbose',
      '-h',
      '--help',
      '-V',
      '--version',
    ],
    values: ['-T', '--sched-runtime', '-P', '--sched-period', '-D', '--sched-deadline'],
  }),
  ionice: wrapperOptions({
    flags: ['-t', '--ignore', '-h', '--help', '-V', '--version'],
    values: ['-c', '--class', '-n', '--classdata', '-p', '--pid', '-P', '--pgid', '-u', '--uid'],
  }),
  flock: wrapperOptions({
    flags: [
      '-s',
      '--shared',
      '-x',
      '-e',
      '--exclusive',
      '-u',
      '--unlock',
      '-n',
      '--nonblock',
      '-o',
      '--close',
      '-F',
      '--no-fork',
      '--verbose',
      '-h',
      '--help',
      '-V',
      '--version',
    ],
    values: ['-w', '--timeout', '-E', '--conflict-exit-code'],
    // -c runs its value as a `sh -c` command string, not an operand.
    dynamic: ['-c', '--command'],
  }),
  prlimit: wrapperOptions({
    flags: ['--noheadings', '--raw', '-v', '--verbose', '-h', '--help', '-V', '--version'],
    values: [
      '-p',
      '--pid',
      '-o',
      '--output',
      '--as',
      '--core',
      '--cpu',
      '--data',
      '--fsize',
      '--locks',
      '--memlock',
      '--msgqueue',
      '--nice',
      '--nofile',
      '--nproc',
      '--rss',
      '--rtprio',
      '--rttime',
      '--sigpending',
      '--stack',
    ],
  }),
  setpriv: wrapperOptions({
    flags: [
      '-d',
      '--dump',
      '--nnp',
      '--no-new-privs',
      '--clear-groups',
      '--keep-groups',
      '--init-groups',
      '--reset-env',
      '-h',
      '--help',
      '-V',
      '--version',
    ],
    values: [
      '--ambient-caps',
      '--inh-caps',
      '--bounding-set',
      '--ruid',
      '--euid',
      '--rgid',
      '--egid',
      '--reuid',
      '--regid',
      '--groups',
      '--securebits',
      '--pdeathsig',
      '--selinux-label',
      '--apparmor-profile',
      '--env',
    ],
  }),
  capsh: wrapperOptions({
    flags: [
      '--current',
      '--has-ambient',
      '--has-no-new-privs',
      '--license',
      '--modes',
      '--no-new-privs',
      '--noamb',
      '--noenv',
      '--print',
      '--quiet',
      '--strict',
      '--dropall',
      '-h',
      '--help',
      '-v',
      '--verbose',
    ],
    values: [
      '--addamb',
      '--cap-uid',
      '--caps',
      '--chroot',
      '--decode',
      '--delamb',
      '--drop',
      '--explain',
      '--forkfor',
      '--gid',
      '--groups',
      '--has-a',
      '--has-b',
      '--has-i',
      '--has-p',
      '--iab',
      '--inh',
      '--inmode',
      '--is-uid',
      '--is-gid',
      '--keep',
      '--killit',
      '--secbits',
      '--suggest',
      '--supports',
      '--uid',
      '--user',
      '--raise',
      '--lower',
    ],
    optional: ['--mode'],
    // --shell selects the interpreter used by `--` command execution.
    dynamic: ['--shell', '-s'],
  }),
  chroot: wrapperOptions({
    flags: ['--skip-chdir', '--help', '--version'],
    values: ['--groups', '--userspec'],
  }),
  runuser: wrapperOptions({
    flags: ['-m', '-p', '--preserve-environment', '-h', '--help', '-V', '--version'],
    values: [
      '-u',
      '--user',
      '-w',
      '--whitelist-environment',
      '-g',
      '--group',
      '-G',
      '--supp-group',
    ],
    // The su-compatible options only exist without -u; each lands in a shell.
    dynamic: [
      '-c',
      '--command',
      '--session-command',
      '-s',
      '--shell',
      '-f',
      '--fast',
      '-l',
      '--login',
    ],
  }),
  doas: wrapperOptions({
    flags: ['-n', '-S', '-v', '-k', '-L', '-N', '-d', '-h', '--help'],
    values: ['-u', '-C', '-a', '-D', '-t', '-T', '-g', '-p'],
    dynamic: ['-s', '-e', '-i'],
  }),
  pkexec: wrapperOptions({
    flags: ['--disable-internal-agent', '--help', '--version'],
    values: ['-u', '--user'],
  }),
  run0: wrapperOptions({
    flags: [
      '--user',
      '--system',
      '-h',
      '--help',
      '--version',
      '-q',
      '--quiet',
      '-v',
      '--verbose',
      '-t',
      '--pty',
      '-P',
      '--pipe',
      '-G',
      '--collect',
      '-l',
      '--lightweight',
      '--same-dir',
      '-d',
      '-r',
      '--remain-after-exit',
      '--no-ask-password',
      '--no-block',
    ],
    values: [
      '--uid',
      '--gid',
      '--nice',
      '-E',
      '--setenv',
      '-D',
      '--chdir',
      '--description',
      '-u',
      '--unit',
      '-p',
      '--property',
      '-M',
      '--machine',
      '-H',
      '--host',
      '--slice',
      '--background',
      '--shell-prompt-prefix',
      '--set-credential',
      '--load-credential',
      '--import-credential',
      '--json',
    ],
  }),
  setarch: wrapperOptions({
    flags: [
      '-B',
      '--32bit',
      '-F',
      '--fdpic-funcptrs',
      '-I',
      '--short-inode',
      '-L',
      '--addr-compat-layout',
      '-R',
      '--addr-no-randomize',
      '-S',
      '--whole-seconds',
      '-T',
      '--sticky-timeouts',
      '-X',
      '--read-implies-exec',
      '-Z',
      '--mmap-page-zero',
      '-3',
      '--3gb',
      '--4gb',
      '--uname-2.6',
      '-v',
      '--verbose',
      '-h',
      '--help',
      '-V',
      '--version',
    ],
  }),
  strace: wrapperOptions({
    flags: [
      '-a',
      '-A',
      '-c',
      '-C',
      '-d',
      '-D',
      '-f',
      '-h',
      '-i',
      '-k',
      '-q',
      '-r',
      '-t',
      '-T',
      '-v',
      '-V',
      '-w',
      '-x',
      '-y',
      '-z',
      '-Z',
      '--seccomp-bpf',
      '--daemonize',
      '--follow-forks',
      '--failed-only',
      '--raw',
      '--quiet',
      '--absolute-timestamps',
      '--relative-timestamps',
      '--stack-traces',
      '--no-abbrev',
      '--output-separately',
      '--debug',
      '--help',
      '--version',
    ],
    values: [
      '-e',
      '-E',
      '-o',
      '-O',
      '-p',
      '-P',
      '-s',
      '-S',
      '-u',
      '-U',
      '-I',
      '-b',
      '-n',
      '-X',
      '--trace',
      '--env',
      '--output',
      '--attach',
      '--trace-path',
      '--overhead',
      '--sort-by',
      '--interruptible',
      '--detach-on',
      '--syscall-number',
      '--const-print-style',
      '--inject',
      '--fault',
      '--signal',
      '--read',
      '--columns',
      '--output-append-mode',
      '--user',
      '--string-limit',
      '--kvm',
    ],
    optional: ['--status', '--decode-fds', '--decode-pids'],
  }),
  ltrace: wrapperOptions({
    flags: ['-c', '-C', '-d', '-f', '-h', '-i', '-L', '-r', '-R', '-S', '-t', '-T', '-V'],
    values: ['-a', '-D', '-e', '-E', '-F', '-l', '-n', '-o', '-p', '-s', '-u', '-w', '-x'],
  }),
  nsenter: wrapperOptions({
    flags: [
      '-a',
      '--all',
      '-F',
      '--no-fork',
      '-Z',
      '--follow-context',
      '--preserve-credentials',
      '-h',
      '--help',
      '-V',
      '--version',
    ],
    values: ['-t', '--target', '-S', '--setuid', '-G', '--setgid', '--wdns'],
    optional: [
      '-m',
      '--mount',
      '-u',
      '--uts',
      '-i',
      '--ipc',
      '-n',
      '--net',
      '-p',
      '--pid',
      '-C',
      '--cgroup',
      '-U',
      '--user',
      '-T',
      '--time',
      '-r',
      '--root',
      '-w',
      '--wd',
    ],
  }),
  unshare: wrapperOptions({
    flags: [
      '-f',
      '--fork',
      '-r',
      '--map-root-user',
      '-c',
      '--map-current-user',
      '--map-auto',
      '--keep-caps',
      '-h',
      '--help',
      '-V',
      '--version',
    ],
    values: [
      '-R',
      '--root',
      '-w',
      '--wd',
      '-S',
      '--setuid',
      '-G',
      '--setgid',
      '--monotonic',
      '--boottime',
      '--map-user',
      '--map-group',
      '--map-users',
      '--map-groups',
      '--propagation',
      '--setgroups',
    ],
    optional: [
      '-m',
      '--mount',
      '-u',
      '--uts',
      '-i',
      '--ipc',
      '-n',
      '--net',
      '-p',
      '--pid',
      '-U',
      '--user',
      '-C',
      '--cgroup',
      '-T',
      '--time',
      '--kill-child',
      '--mount-proc',
    ],
  }),
  'start-stop-daemon': wrapperOptions({
    flags: [
      '-b',
      '--background',
      '-m',
      '--make-pidfile',
      '-o',
      '--oknodo',
      '-q',
      '--quiet',
      '-R',
      '--remove-pidfile',
      '-S',
      '--start',
      '-K',
      '--stop',
      '-T',
      '--test',
      '-t',
      '--no-close',
      '--status',
      '-v',
      '--verbose',
      '--notify-await',
      '-H',
      '--help',
      '-V',
      '--version',
    ],
    values: [
      '-p',
      '--pidfile',
      '-u',
      '--user',
      '-n',
      '--name',
      '-s',
      '--signal',
      '-r',
      '--retry',
      '-c',
      '--chuid',
      '-g',
      '--group',
      '-d',
      '--chdir',
      '-C',
      '--chroot',
      '-N',
      '--nicelevel',
      '-I',
      '--iosched',
      '-k',
      '--umask',
      '-O',
      '--output',
      '-P',
      '--pid',
      '--ppid',
      '--procsched',
      '--notify-timeout',
    ],
    // --exec/--startas name the program instead of a command operand.
    dynamic: ['-x', '--exec', '-a', '--startas'],
  }),
  'ssh-agent': wrapperOptions({
    flags: ['-c', '-s', '-D', '-d', '-k'],
    values: ['-a', '-E', '-O', '-P', '-t'],
  }),
  sshpass: wrapperOptions({
    flags: ['-e', '-v', '-h', '-V'],
    values: ['-f', '-d', '-p', '-P'],
  }),
  'dbus-run-session': wrapperOptions({
    flags: ['--help', '--version'],
    values: ['--dbus-daemon', '--config-file'],
  }),
  'dbus-launch': wrapperOptions({
    flags: [
      '--sh-syntax',
      '--csh-syntax',
      '--auto-syntax',
      '--exit-with-session',
      '--close-stderr',
      '--binary-syntax',
      '-h',
      '--help',
      '--version',
    ],
    values: ['--autolaunch', '--config-file'],
  }),
  envdir: wrapperOptions({}),
  envuidgid: wrapperOptions({ flags: ['-d', '-s', '-e'] }),
  setuidgid: wrapperOptions({ flags: ['-s'] }),
  setlock: wrapperOptions({ flags: ['-n', '-N', '-x', '-X'] }),
  softlimit: wrapperOptions({
    values: ['-m', '-d', '-s', '-a', '-f', '-c', '-r', '-l', '-p', '-o', '-t'],
  }),
  chpst: wrapperOptions({
    flags: ['-v', '-P', '-0', '-1', '-2'],
    values: ['-u', '-U', '-e', '-/', '-n', '-l', '-L', '-m', '-d', '-o', '-p', '-f', '-c'],
  }),
  pgrphack: wrapperOptions({}),
  dtach: wrapperOptions({
    flags: ['-n', '-a', '-A', '-c', '-E', '-p', '-z', '-N', '-v'],
    values: ['-e', '-r'],
  }),
  abduco: wrapperOptions({
    flags: ['-r', '-f', '-l', '-p', '-n', '-c', '-A', '-a', '-v'],
    values: ['-e'],
  }),
  numactl: wrapperOptions({
    flags: [
      '-l',
      '--localalloc',
      '-s',
      '--show',
      '-H',
      '--hardware',
      '-a',
      '--all',
      '-v',
      '--verbose',
      '-V',
      '--version',
      '-h',
      '--dump',
      '--dump-nodes',
    ],
    values: [
      '-i',
      '--interleave',
      '-m',
      '--membind',
      '-N',
      '--cpunodebind',
      '-C',
      '--physcpubind',
      '-p',
      '--preferred',
      '-L',
      '--length',
      '-o',
      '--offset',
      '-f',
      '--file',
      '--shmmode',
      '--shm',
    ],
  }),
  cpulimit: wrapperOptions({
    flags: ['-b', '-f', '-s', '-z', '-i', '-q', '-v', '-V', '-h', '-k', '--lazy'],
    values: ['-l', '--limit', '-c', '--cpu', '-p', '--pid', '-e', '--exe', '-P', '--path'],
  }),
  trickle: wrapperOptions({
    flags: ['-v', '-V', '-s', '-h'],
    values: ['-d', '-u', '-w', '-l', '-t', '-n', '-I', '-P', '-c', '-L'],
  }),
  schedtool: wrapperOptions({
    flags: ['-F', '-R', '-O', '-B', '-I', '-D', '-M', '-v', '-h', '-N', '-Q', '-m', '-T', '-E'],
    values: ['-p', '-a', '-n', '-t', '-d'],
    // -e marks the exec target rather than an option value.
    dynamic: ['-e'],
  }),
  stdbuf: wrapperOptions({
    flags: ['--help', '--version'],
    values: ['-i', '--input', '-o', '--output', '-e', '--error'],
  }),
  eatmydata: wrapperOptions({ flags: ['--help', '--version'] }),
  fakeroot: wrapperOptions({
    flags: ['-u', '--unknown-is-real', '-h', '--help', '-v', '--version'],
    values: ['-l', '--lib', '-f', '--faked', '-i', '-s', '-b', '--fd-base'],
  }),
  runcon: wrapperOptions({
    flags: ['-c', '--compute', '-h', '--help', '-V', '--version'],
    values: ['-u', '--user', '-r', '--role', '-t', '--type', '-l', '--range'],
  }),
  catchsegv: wrapperOptions({ flags: ['--help'] }),
  xterm: wrapperOptions({ dynamic: ['-e'] }),
  urxvt: wrapperOptions({ dynamic: ['-e'] }),
  rxvt: wrapperOptions({ dynamic: ['-e'] }),
  st: wrapperOptions({ dynamic: ['-e'] }),
  alacritty: wrapperOptions({ dynamic: ['-e', '--command'] }),
  kitty: wrapperOptions({}),
  konsole: wrapperOptions({ dynamic: ['-e'] }),
  'gnome-terminal': wrapperOptions({ dynamic: ['-e', '-x'] }),
  foot: wrapperOptions({}),
  ghostty: wrapperOptions({ dynamic: ['-e', '--command'] }),
  'systemd-run': wrapperOptions({
    flags: [
      '--scope',
      '--user',
      '--system',
      '--wait',
      '--collect',
      '-G',
      '--pipe',
      '-P',
      '--pty',
      '-t',
      '--quiet',
      '-q',
      '--no-ask-password',
      '--no-block',
      '--remain-after-exit',
      '-r',
      '--same-dir',
      '-d',
      '--send-sighup',
      '--slice-inherit',
      '-v',
      '--verbose',
      '-h',
      '--help',
      '--version',
    ],
    values: [
      '-u',
      '--unit',
      '-p',
      '--property',
      '-E',
      '--setenv',
      '-M',
      '--machine',
      '-H',
      '--host',
      '--uid',
      '--gid',
      '--nice',
      '--description',
      '--slice',
      '--service-type',
      '--working-directory',
      '--on-active',
      '--on-boot',
      '--on-calendar',
      '--on-clock-change',
      '--on-startup',
      '--on-timezone-change',
      '--on-unit-active',
      '--on-unit-inactive',
      '--path-property',
      '--socket-property',
      '--timer-property',
      '--shell-prompt-prefix',
      '--json',
    ],
    // -S/--shell invokes an interactive shell, not a command operand.
    dynamic: ['-S', '--shell'],
  }),
  'systemd-nspawn': wrapperOptions({ flags: ['--help', '--version'] }),
  bwrap: wrapperOptions({ flags: ['--help', '--version'] }),
  firejail: wrapperOptions({ flags: ['--help', '--version'] }),
  nsjail: wrapperOptions({}),
  valgrind: wrapperOptions({ flags: ['--help', '--version'] }),
  proot: wrapperOptions({ flags: ['--help', '--version'] }),
  fakechroot: wrapperOptions({ flags: ['--help', '--version'] }),
  'qemu-x86_64': wrapperOptions({}),
  'qemu-i386': wrapperOptions({}),
  'qemu-aarch64': wrapperOptions({}),
  'qemu-arm': wrapperOptions({}),
  'qemu-riscv64': wrapperOptions({}),
  'qemu-mips': wrapperOptions({}),
  'qemu-ppc': wrapperOptions({}),
  'qemu-s390x': wrapperOptions({}),
  'qemu-sparc': wrapperOptions({}),
  's6-envdir': wrapperOptions({}),
  's6-envuidgid': wrapperOptions({ flags: ['-i', '-D', '-B', '-d', '-s', '-e'] }),
  's6-setuidgid': wrapperOptions({}),
  's6-setlock': wrapperOptions({ flags: ['-n', '-N', '-x', '-X'] }),
  's6-softlimit': wrapperOptions({
    values: ['-m', '-d', '-s', '-a', '-f', '-c', '-r', '-l', '-p', '-o', '-t'],
  }),
  's6-applyuidgid': wrapperOptions({
    flags: ['-z', '-L', '-l', '-U'],
    values: ['-u', '-g', '-G', '-d', '-D'],
  }),
  's6-setsid': wrapperOptions({ flags: ['-i', '-s', '-g', '-q', '-w', '-f', '-d', '-D'] }),
  ldso: wrapperOptions({
    flags: [
      '--list',
      '--verify',
      '--inhibit-cache',
      '--help',
      '--version',
      '--usage',
      '--list-diagnostics',
    ],
    values: [
      '--library-path',
      '--inhibit-rpath',
      '--audit',
      '--preload',
      '--argv0',
      '--glibc-hwcaps-prepend',
      '--glibc-hwcaps-mask',
    ],
  }),
};

function commandBase(value) {
  return String(value ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(/\.exe$/i, '')
    .toLowerCase();
}

function skipWrapperOptions(wrapper, args) {
  const options = WRAPPER_OPTIONS[wrapper];
  let i = 0;
  while (i < args.length) {
    const token = String(args[i]);
    if (token === '--') return i + 1;
    // sudo accepts assignments interspersed with options, until -- or the
    // command. env instead accepts assignments only after its options.
    if (wrapper === 'sudo' && token[0] !== '/' && token[0] !== '=' && token.includes('=')) {
      if (!token.startsWith('-')) {
        i++;
        continue;
      }
    }
    // capsh's `==`/`=+` re-exec forms hide another complete capsh argv.
    if (wrapper === 'capsh' && (token === '==' || token === '=+')) return AMBIGUOUS_DISPATCH;
    if (!token.startsWith('-') || token === '-') break;
    if (wrapper === 'nice' && /^-\d+$/.test(token)) {
      i++;
      continue;
    }
    if (token.startsWith('--')) {
      const equals = token.indexOf('=');
      const kind = options.get(equals < 0 ? token : token.slice(0, equals));
      if (!kind || kind === 'dynamic' || (kind === 'flag' && equals >= 0))
        return AMBIGUOUS_DISPATCH;
      if (kind === 'value' && equals < 0 && ++i >= args.length) return AMBIGUOUS_DISPATCH;
    } else {
      for (let j = 1; j < token.length; j++) {
        const kind = options.get(`-${token[j]}`);
        if (!kind || kind === 'dynamic') return AMBIGUOUS_DISPATCH;
        if (kind !== 'flag') {
          // Required short values may be attached or occupy the next
          // argument. Optional values consume only the attached suffix.
          if (kind === 'value' && j === token.length - 1 && ++i >= args.length)
            return AMBIGUOUS_DISPATCH;
          break;
        }
      }
    }
    i++;
  }
  return i;
}

/**
 * Locate only a known launcher's command operand; `env printf sh` passes sh
 * as data. Ambiguous dispatch fails closed rather than guessing a boundary.
 * This recognizes argv intent, not arbitrary program behavior: a trusted
 * executable can itself run a shell. OS confinement remains a separate gate.
 */
function dispatchedCommand(wrapper, args, { aliased = false } = {}) {
  const a = Array.isArray(args) ? args : [];
  let i = skipWrapperOptions(wrapper, a);
  if (i === AMBIGUOUS_DISPATCH) return i;
  if (wrapper === 'env') {
    if (a[i] === '-') i++; // Legacy ignore-environment operand.
    while (i < a.length) {
      const operand = String(a[i]);
      // env implementations disagree about option parsing after legacy - or
      // assignments: uutils still reparses -S here. An option-like operand
      // cannot establish a fixed command, including --split-string=value.
      if (operand.startsWith('-') && operand !== '--') return AMBIGUOUS_DISPATCH;
      if (!operand.includes('=')) break;
      i++;
    }
  } else if (wrapper === 'timeout') {
    if (i >= a.length) return AMBIGUOUS_DISPATCH;
    i++; // DURATION
  } else if (wrapper === 'runuser') {
    // A literal '-' operand selects su-compatible login shell semantics.
    if (a[i] === '-') return AMBIGUOUS_DISPATCH;
    // Only -u/--user mode dispatches a command operand; the su-compatible
    // form runs a shell and hands it the remaining arguments.
    const hasUser = a.slice(0, i).some((t) => /^-u($|\S)|^--user($|=)/.test(String(t)));
    if (!hasUser) return AMBIGUOUS_DISPATCH;
  } else if (wrapper === 'runcon') {
    // A leading context operand only exists without -c/-u/-r/-t/-l.
    const hasContextOptions = a
      .slice(0, i)
      .some((t) => /^-[curtl]($|\S)|^--(compute|user|role|type|range)($|=)/.test(String(t)));
    if (!hasContextOptions) i++;
  } else if (wrapper === 'setarch' && !aliased) {
    // An arch operand may precede options, which reparse after it.
    if (i < a.length && SETARCH_ARCHES.has(commandBase(a[i]))) {
      i++;
      const resumed = skipWrapperOptions(wrapper, a.slice(i));
      if (resumed === AMBIGUOUS_DISPATCH) return resumed;
      i += resumed;
    }
  }
  const positionals = WRAPPER_POSITIONALS[wrapper] ?? 0;
  for (let n = 0; n < positionals && i < a.length; n++) i++;
  // flock uniquely honors -c/--command after the file operand, running the
  // rest as a shell command string; other post-operand tokens are the command.
  if (wrapper === 'flock' && i < a.length && (a[i] === '-c' || a[i] === '--command'))
    return AMBIGUOUS_DISPATCH;
  if (i < a.length) return [a[i], a.slice(i + 1)];
  // Bare sudo implies a shell, as do the launchers whose missing operand
  // defaults to one. Other missing operands are ambiguous beneath xargs.
  if (WRAPPER_MISSING_AMBIGUOUS.has(wrapper)) return AMBIGUOUS_DISPATCH;
  return null;
}

export function invocationRequiresShellCapability(executable, args = []) {
  let command = executable;
  let argv = Array.isArray(args) ? args : [];
  let inputCanAppendArgs = false;
  for (let depth = 0; depth < 16; depth++) {
    const base = commandBase(command);
    if (SHELL_BASENAMES.has(base)) return true;
    if (SHELL_MEDIATED.has(base)) return true;
    const canonical = WRAPPER_ALIASES.get(base) ?? (LOADER_BASENAME.test(base) ? 'ldso' : base);
    const shellTokens = ARGV_SHELL_TOKENS.get(canonical);
    if (shellTokens) {
      const hit = argv.some((arg) => {
        const s = String(arg);
        return shellTokens.tokens?.has(s) || shellTokens.prefixes?.some((p) => s.startsWith(p));
      });
      return hit || inputCanAppendArgs;
    }
    if (!SHELL_WRAPPERS.has(canonical)) return false;
    const next = dispatchedCommand(canonical, argv, { aliased: canonical !== base });
    if (next === AMBIGUOUS_DISPATCH) return true;
    if (!next) return inputCanAppendArgs;
    // `xargs env` can supply env's command from input. Conversely,
    // `xargs env printf` has a fixed command and keeps its ordinary argv.
    if (canonical === 'xargs') inputCanAppendArgs = true;
    [command, argv] = next;
  }
  // Excessive wrapper nesting cannot be proven non-shell.
  return true;
}

export function killProcessGroup(pgid, signal = 'SIGTERM') {
  if (pgid == null) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    try {
      process.kill(pgid, signal);
      return true;
    } catch {
      return false;
    }
  }
}

const ALLOWED_SHELL_BASENAMES = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ash',
  'ksh',
  'fish',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
]);

function validateShellPath(candidate, fallback) {
  if (typeof candidate !== 'string') return fallback;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) return fallback;
  const base = trimmed.split(/[\\/]/).pop().toLowerCase();
  if (!ALLOWED_SHELL_BASENAMES.has(base)) return fallback;
  return trimmed;
}

function validateSpawnTarget(executable, args) {
  if (typeof executable !== 'string' || !executable.trim() || executable.includes('\0')) {
    throw new TypeError('spawn executable must be a non-empty string without NUL bytes');
  }
  if (!Array.isArray(args)) {
    throw new TypeError('spawn args must be an array of strings');
  }
  const safeArgs = [];
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.includes('\0')) {
      throw new TypeError('spawn arguments must be strings without NUL bytes');
    }
    safeArgs.push(arg);
  }
  return { executable, args: safeArgs };
}

function defaultShell() {
  if (process.platform === 'win32') return validateShellPath(process.env.COMSPEC, 'cmd.exe');
  return validateShellPath(process.env.SHELL, '/bin/sh');
}

function shellArgs(shell, command) {
  const name = String(shell).split(/[\\/]/).pop().toLowerCase();
  if (name === 'cmd' || name === 'cmd.exe') return ['/c', command];
  if (name === 'powershell' || name === 'powershell.exe') return ['-Command', command];
  if (name === 'pwsh' || name === 'pwsh.exe') return ['-Command', command];
  // Child env is explicit/allowlisted; a login shell could source user profiles
  // and silently reintroduce credentials or mutate PATH outside that contract.
  return ['-c', command];
}

/**
 * In-process PtyJob supervisor. Live jobs die with this process.
 * Durable identity (device/session cwd/env) lives in SessionStore and does
 * not move devices.
 */
export class JobSupervisor {
  constructor({
    device_id,
    host = 'local',
    persistDir = null,
    sessionStore = null,
    ringBytes,
    policy = null,
    runtimeLedger = null,
    auditStore = null,
    execConfinement = 'none',
  } = {}) {
    const id = device_id || getLocalIdentity().device_id;
    this.device_id = id;
    this.host = host;
    this.sessionStore = sessionStore || new SessionStore({ device_id: id, host, persistDir });
    if (this.sessionStore.device_id !== this.device_id) {
      throw new AffinityError('session store device_id does not match supervisor');
    }
    this.runtimeLedger = runtimeLedger || new RuntimeLedgerAdapter({ device_id: id, persistDir });
    this._ownsAuditStore = false;
    if (auditStore) {
      this.auditStore = auditStore;
    } else if (persistDir) {
      const dbPath = resolveAuditDbPath({ persistDir });
      this.auditStore = new AuditStore({ path: dbPath });
      this._ownsAuditStore = true;
    } else {
      this.auditStore = null;
    }
    this.ringBytes = ringBytes;
    // A declared native backend capability is not OS enforcement. Until
    // commanderd installs filesystem/network restrictions before spawn
    // (CHE-166), every execution path denies sandboxed-class processes.
    // Trusted-class execution remains explicit and ambient by contract.
    this.execConfinement = execConfinement;
    this.policy =
      policy ??
      Policy.sandboxed({
        principal: { id: 'jobs', kind: 'mcp' },
      });
    /** @type {Map<string, object>} */
    this.jobs = new Map();
    /** Running jobs only: pid -> job_id. Never a cross-device route. */
    this.pidIndex = new Map();
    this.defaultSession = null;
  }

  openSession(opts = {}) {
    const session = this.sessionStore.open({
      device_id: opts.device_id || this.device_id,
      session_id: opts.session_id,
      cwd: opts.cwd,
      envOverlay: opts.envOverlay,
      owner: opts.owner,
    });
    this.runtimeLedger?.recordSession(session);
    return session;
  }

  /** Request-scoped policy lease: fresh wall-time/step counters, shared rate limiter. */
  leasePolicy(options) {
    return this.policy.lease(options);
  }

  prepareRun({
    device_id,
    session_id,
    job_id,
    command,
    cwd,
    env,
    envOverlay = {},
    secrets = [],
    policy: requestPolicy = null,
  } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) throw new AffinityError('session_id is required to spawn a job');
    const session = this.sessionStore.get({ device_id: this.device_id, session_id });
    if (!session) throw new AffinityError(`unknown session ${session_id} on this device`);
    const activePolicy = requestPolicy ?? this.leasePolicy();
    activePolicy.assertShell();
    activePolicy.assertExec();
    // Deny on the capability gap first so the reported cause is the missing
    // grant; sandboxed-class exec still fails closed below because no
    // execution backend installs OS isolation yet (CHE-166).
    activePolicy.assertExecConfinement('none');
    const rawEnv = env || this.sessionStore.childEnv(session_id, envOverlay);
    const childEnv = activePolicy.sealEnvSync(rawEnv, secrets);
    return {
      device_id: this.device_id,
      session_id,
      job_id: job_id || newId('job'),
      command,
      cwd: cwd || session.cwd,
      env: childEnv,
    };
  }

  prepareExec({
    device_id,
    session_id,
    job_id,
    executable,
    args = [],
    cwd,
    env,
    envOverlay = {},
    secrets = [],
    policy: requestPolicy = null,
  } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) throw new AffinityError('session_id is required to spawn a job');
    if (!executable) throw new Error('executable is required');
    const session = this.sessionStore.get({ device_id: this.device_id, session_id });
    if (!session) throw new AffinityError(`unknown session ${session_id} on this device`);
    const activePolicy = requestPolicy ?? this.leasePolicy();
    activePolicy.assertExec();
    // Shell intent expressed through argv mode must still hold the dedicated
    // process.shell grant: /bin/sh -c <cmd> (directly or via env/busybox) is
    // the same authority as command-string execution and would otherwise
    // bypass the exec/shell capability split (audit CGC-2, 2026-11-06).
    if (invocationRequiresShellCapability(executable, args)) activePolicy.assertShell();
    // commanderd does not transmit or enforce this declared confinement.
    // Never let a label 'os-sandbox' authorize an unrestricted native spawn.
    activePolicy.assertExecConfinement('none');
    const rawEnv = env || this.sessionStore.childEnv(session_id, envOverlay);
    const childEnv = activePolicy.sealEnvSync(rawEnv, secrets);
    return {
      device_id: this.device_id,
      session_id,
      job_id: job_id || newId('job'),
      executable,
      args: Array.isArray(args) ? [...args] : [],
      cwd: cwd || session.cwd,
      env: childEnv,
    };
  }

  /**
   * Spawn a process group and register a stable job_id. Returns the job
   * record immediately; use waitFor() for wait policies.
   */
  spawnSync({
    device_id,
    session_id,
    job_id,
    command,
    executable,
    args,
    shell,
    cwd,
    env,
    envOverlay = {},
    timeoutMs = null,
    wait = 'exit',
    regex = null,
    idleMs = 200,
    onData = null,
    secrets = [],
    policy: requestPolicy = null,
  } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) throw new AffinityError('session_id is required to spawn a job');
    const session = this.sessionStore.get({ device_id: this.device_id, session_id });
    if (!session) throw new AffinityError(`unknown session ${session_id} on this device`);

    const activePolicy = requestPolicy ?? this.leasePolicy();
    if (!executable || invocationRequiresShellCapability(executable, args))
      activePolicy.assertShell();
    activePolicy.assertExec();
    activePolicy.assertExecConfinement('none');
    const rawEnv = env || this.sessionStore.childEnv(session_id, envOverlay);
    const childEnv = activePolicy.sealEnvSync(rawEnv, secrets);
    const workdir = cwd || session.cwd;
    const shellPath = shell ? validateShellPath(shell, defaultShell()) : defaultShell();
    const rawExecutable = executable || shellPath;
    const rawArgs = executable ? args || [] : shellArgs(shellPath, command);
    const { executable: spawnExecutable, args: spawnArgs } = validateSpawnTarget(
      rawExecutable,
      rawArgs
    );

    const child = spawn(spawnExecutable, spawnArgs, {
      cwd: workdir,
      env: childEnv,
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const jid = job_id || newId('job');
    const pid = child.pid ?? null;
    const started = Date.now();
    const ring = new OutputRing({ maxBytes: this.ringBytes });
    const proto = createJob({
      device_id: this.device_id,
      session_id,
      job_id: jid,
      pid,
      pgid: pid,
      state: 'running',
      timeout_ms: timeoutMs,
    });

    const job = {
      ...proto,
      command: command || [spawnExecutable, ...(spawnArgs || [])].join(' '),
      cwd: workdir,
      host: this.host,
      child,
      pgid: pid,
      ring,
      started,
      wait,
      regex,
      idleMs,
      timeoutMs,
      onData,
      exitCode: null,
      signal: null,
      leaderExited: false,
      exited: false,
      timeoutKilled: false,
      policy: activePolicy,
      budgetMs: activePolicy.remainingWallTimeMs(),
    };

    this.jobs.set(jid, job);
    if (pid != null) this.pidIndex.set(pid, jid);
    this.runtimeLedger?.recordJob(job);
    this._attachChild(job);
    return job;
  }

  /**
   * Register a child already spawned by mcp-compat. Same job identity rules
   * as spawnSync: PID is local, job_id is stable, device affinity is sticky.
   */
  adopt({
    child,
    device_id,
    session_id,
    job_id,
    command = '',
    cwd,
    timeoutMs = null,
    onData = null,
    policy: requestPolicy = null,
  } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) throw new AffinityError('session_id is required to adopt a job');
    const session = this.sessionStore.get({ device_id: this.device_id, session_id });
    if (!session) throw new AffinityError(`unknown session ${session_id} on this device`);
    if (!child) throw new Error('adopt requires a child process');

    const activePolicy = requestPolicy ?? this.leasePolicy();
    const jid = job_id || newId('job');
    const pid = child.pid ?? null;
    const proto = createJob({
      device_id: this.device_id,
      session_id,
      job_id: jid,
      pid,
      pgid: pid,
      state: 'running',
      timeout_ms: timeoutMs,
    });
    const job = {
      ...proto,
      command,
      cwd: cwd || session.cwd,
      host: this.host,
      child,
      pgid: pid,
      ring: new OutputRing({ maxBytes: this.ringBytes }),
      started: Date.now(),
      wait: 'timeout',
      regex: null,
      idleMs: 200,
      timeoutMs,
      onData,
      exitCode: null,
      signal: null,
      leaderExited: false,
      exited: false,
      timeoutKilled: false,
      policy: activePolicy,
      budgetMs: activePolicy.remainingWallTimeMs(),
    };
    this.jobs.set(jid, job);
    if (pid != null) this.pidIndex.set(pid, jid);
    this.runtimeLedger?.recordJob(job);
    this._attachChild(job);
    return job;
  }

  _attachChild(job) {
    const { child, ring, onData, pid, job_id: jid } = job;
    const onChunk = (stream) => (buf) => {
      const text = buf.toString();
      ring.append(stream, buf);
      if (typeof onData === 'function') onData(stream, text);
    };
    child.stdout?.on('data', onChunk('stdout'));
    child.stderr?.on('data', onChunk('stderr'));
    child.stdin?.on('error', () => {
      // EPIPE when the child exits before stdin is consumed; 'close' records the exit.
    });
    child.on('exit', (code, signal) => {
      // Once the leader process exits, the OS may recycle its pid/pgid even
      // while inherited stdio pipes remain open in a setsid grandchild.
      job.leaderExited = true;
      job.exitCode = code;
      job.signal = signal;
    });
    child.on('error', (error) => {
      job.leaderExited = true;
      job.exited = true;
      job.state = 'failed';
      this.runtimeLedger?.recordJob(job, error instanceof Error ? error.message : 'child_error');
    });
    child.on('close', (code, signal) => {
      job.leaderExited = true;
      job.exited = true;
      job.exitCode = code;
      job.signal = signal;
      if (job.state !== 'cancelled') job.state = signal ? 'signaled' : 'exited';
      if (pid != null && this.pidIndex.get(pid) === jid) {
        this.pidIndex.delete(pid);
      }
      this.runtimeLedger?.recordJob(job);
    });
  }

  run(opts) {
    // Reject malformed input before spawning a process or consuming a job lease.
    if (opts?.stdin != null && typeof opts.stdin !== 'string') {
      throw new Error('stdin must be a string');
    }
    const job = this.spawnSync(opts);
    if (opts?.stdin != null) {
      job.child.stdin?.end(opts.stdin);
    } else {
      job.child.stdin?.end();
    }
    return this.waitFor(job, opts).then((result) => ({ job, result }));
  }

  waitFor(job, opts = {}) {
    const wait = opts.wait ?? job.wait ?? 'exit';
    const regex = opts.regex ?? job.regex;
    const idleMs = opts.idleMs ?? job.idleMs ?? 200;
    const timeoutMs = opts.timeoutMs ?? job.timeoutMs;
    // Request-scoped: the job's spawn-time lease, not the gateway-lifetime
    // policy, so gateway uptime cannot starve a fresh request (#56).
    const budgetMs = job.budgetMs ?? (job.policy ?? this.policy).remainingWallTimeMs();

    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer !== null) {
          clearInterval(timer);
          timer = null;
        }
        job.child?.stdout?.off('data', tick);
        job.child?.stderr?.off('data', tick);
        job.child?.off('close', tick);
        job.child?.off('error', tick);
      };
      const finish = (decision) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (decision.kill) {
          job.timeoutKilled = true;
          if (!job.leaderExited && !job.exited) killProcessGroup(job.pgid, 'SIGKILL');
        }
        try {
          resolve(this._result(job, decision));
        } catch (err) {
          reject(err);
        }
      };

      const tick = () => {
        if (settled) return;
        let decision;
        try {
          decision = evaluateWait({
            wait,
            regex,
            idleMs,
            timeoutMs,
            budgetMs,
            started: job.started,
            lastOutputAt: job.ring.lastOutputAt,
            output: job.ring.combinedString(),
            exited: job.exited,
            now: Date.now(),
          });
        } catch (err) {
          settled = true;
          cleanup();
          reject(err);
          return;
        }
        if (decision.done) finish(decision);
      };

      tick();
      if (!settled) {
        timer = setInterval(tick, 25);
        job.child?.stdout?.on('data', tick);
        job.child?.stderr?.on('data', tick);
        job.child?.on('close', tick);
        job.child?.on('error', tick);
      }
    });
  }

  _result(job, decision) {
    let status = 'running';
    if (job.timeoutKilled) status = 'timeout';
    else if (job.exited) status = job.signal ? 'signaled' : 'exited';
    else status = 'running';

    const recorded = appendRunAudit(this.auditStore, {
      device_id: job.device_id,
      session_id: job.session_id,
      job_id: job.job_id,
      status,
      command: job.command,
      exitCode: job.exitCode,
      principal: job.policy?.principal?.id ?? this.policy?.principal?.id ?? 'jobs',
      waitReason: decision.reason,
    });
    const result = createRunResult({
      status,
      exit_code: job.exitCode,
      signal: job.signal,
      stdout: job.ring.stdoutString(),
      stderr: job.ring.stderrString(),
      duration_ms: Date.now() - job.started,
      cwd: job.cwd,
      host: this.host,
      device_id: job.device_id,
      session_id: job.session_id,
      job_id: job.job_id,
      pid: job.pid,
      files_changed: [],
      snapshot_id: null,
      audit_id: recorded?.audit_id ?? null,
    });
    result.stdout_cursor = job.ring.stdoutCursor;
    result.stderr_cursor = job.ring.stderrCursor;
    result.wait_reason = decision.reason;
    return result;
  }

  getJob({ device_id, session_id, job_id }) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!job_id) return null;
    const job = this.jobs.get(job_id);
    if (!job) return null;
    if (job.device_id !== this.device_id) {
      throw new AffinityError('job cannot be routed to another device');
    }
    if (session_id && job.session_id !== session_id) return null;
    return job;
  }

  /**
   * PID is a local attribute. Lookup only succeeds on this device, and when
   * session_id is provided, only inside that session. A colliding PID never
   * rewrites another job_id.
   */
  lookupPid(pid, { device_id, session_id } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!Number.isInteger(pid)) return null;
    const jobId = this.pidIndex.get(pid);
    if (!jobId) return null;
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.device_id !== this.device_id) return null;
    if (session_id && job.session_id !== session_id) return null;
    return job;
  }

  /**
   * Donor MCP still sends pid. Resolve job_id first; pid is a fallback local
   * lookup only. Never treat pid as a route onto another device.
   */
  resolveHandle(args = {}) {
    const addr = pickAddress(args);
    const local = { device_id: this.device_id };
    try {
      assertDeviceAffinity(addr.device_id || this.device_id, this.device_id);
    } catch {
      return null;
    }
    if (addr.job_id) {
      return this.getJob({
        device_id: addr.device_id || this.device_id,
        session_id: addr.session_id,
        job_id: addr.job_id,
      });
    }
    if (Number.isInteger(addr.pid)) {
      return this.lookupPid(addr.pid, {
        device_id: addr.device_id || local.device_id,
        session_id: addr.session_id,
      });
    }
    return null;
  }

  snapshot(args) {
    const job = this.resolveHandle(args);
    if (!job) return null;
    return this._result(job, { reason: 'snapshot', kill: false });
  }

  readWindow(args, { stream = 'stdout', maxBytes } = {}) {
    const job = this.resolveHandle(args);
    if (!job) return null;
    return job.ring.window(stream, { maxBytes });
  }

  writeStdin(args, input) {
    const job = this.resolveHandle(args);
    if (!job || !job.child?.stdin || job.child.stdin.destroyed) return false;
    const text = input.endsWith('\n') ? input : `${input}\n`;
    return job.child.stdin.write(text);
  }

  cancel(args, { signal = 'SIGTERM', killDelayMs = 200 } = {}) {
    const job = typeof args === 'string' ? this.jobs.get(args) : this.resolveHandle(args);
    // A terminal job remains queryable and durably recorded, but its former
    // process-group id is no longer authority to signal anything.  In
    // particular, an OS may reuse that id after the leader exits, even if
    // inherited stdio pipes keep 'close' pending.
    if (!job || job.leaderExited || job.exited) return false;
    const ok = killProcessGroup(job.pgid, signal);
    if (ok) {
      job.state = 'cancelled';
      this.runtimeLedger?.recordJob(job);
    }
    if (killDelayMs > 0) {
      const timer = setTimeout(() => {
        if (!job.leaderExited && !job.exited) killProcessGroup(job.pgid, 'SIGKILL');
      }, killDelayMs);
      timer.unref?.();
    }
    return ok;
  }

  listJobs({ device_id, session_id } = {}) {
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    if (!session_id) return Array.from(this.jobs.values());
    return Array.from(this.jobs.values()).filter((job) => job.session_id === session_id);
  }

  /**
   * Drop live jobs as if this process exited. Persisted sessions remain.
   * In-flight children are killed so tests do not leak process groups.
   */
  forgetLiveJobs({ kill = true } = {}) {
    if (kill) {
      for (const job of this.jobs.values()) {
        if (!job.leaderExited && !job.exited) {
          job.state = 'cancelled';
          this.runtimeLedger?.recordJob(job, 'supervisor_dispose');
          killProcessGroup(job.pgid, 'SIGKILL');
        }
      }
    }
    this.jobs.clear();
    this.pidIndex.clear();
  }

  dispose() {
    this.forgetLiveJobs({ kill: true });
    // forgetLiveJobs records the terminal supervisor_dispose state before
    // killing children. Drain queued ledger writes synchronously and close the
    // adapter so late close/error events or background flushes never touch
    // persistDir after disposal.
    try {
      this.runtimeLedger?.flushSync?.({ close: true });
    } finally {
      this.runtimeLedger = null;
      if (this._ownsAuditStore && this.auditStore) {
        try {
          this.auditStore.close();
        } catch {
          // already closed
        }
        this.auditStore = null;
      }
    }
  }
}

let shared = null;

export function peekSharedSupervisor() {
  return shared;
}

export function getSharedSupervisor() {
  if (!shared) {
    const id = getLocalIdentity();
    const persistDir = process.env.COMMANDER_JOBS_DIR || null;
    shared = new JobSupervisor({
      device_id: id.device_id,
      host: id.host,
      persistDir,
    });
    shared.defaultSession = shared.openSession({
      device_id: id.device_id,
      session_id: id.session_id,
      cwd: process.cwd(),
    });
  }
  const envDevice = process.env.COMMANDER_DEVICE_ID;
  if (envDevice && shared.device_id !== envDevice) {
    throw new IdentityError('COMMANDER_DEVICE_ID does not match supervisor device');
  }
  return shared;
}

export function installSharedSupervisor(supervisor) {
  shared = supervisor;
}

export function resetSharedSupervisorForTests() {
  if (shared) shared.dispose();
  shared = null;
}
