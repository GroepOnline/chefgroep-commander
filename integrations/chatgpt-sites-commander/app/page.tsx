export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-5 px-6 py-16 text-zinc-900">
      <p className="text-sm font-medium uppercase tracking-[0.14em] text-zinc-500">
        ChefGroep · private integration
      </p>
      <h1 className="text-4xl font-semibold tracking-tight">Commander for ChatGPT Sites</h1>
      <p className="max-w-2xl text-lg leading-8 text-zinc-600">
        This Site exposes the existing governed Commander MCP gateway to its associated ChatGPT
        plugin. The upstream credential stays server-side and is never sent to the browser.
      </p>
      <section className="rounded-2xl border border-zinc-200 bg-zinc-50 p-5 text-sm leading-6 text-zinc-700">
        <strong>Deployment policy:</strong> keep the Site owner-only while it uses a shared upstream
        service credential. Every MCP call also requires an independent bridge bearer, configured in
        the calling plugin without exposing it in browser code. Sites access controls alone are not
        caller authentication. Team or public distribution requires per-user authorization at the
        Commander boundary.
      </section>
    </main>
  );
}
