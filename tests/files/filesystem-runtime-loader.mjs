const IS_BINARY_STUB_URL =
  'data:text/javascript,' +
  encodeURIComponent(
    'export async function isBinaryFile(filePath) { return typeof filePath === "string" && filePath.endsWith(".bin"); }\n',
  );

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'isbinaryfile') {
    return {
      shortCircuit: true,
      url: IS_BINARY_STUB_URL,
    };
  }
  if (
    specifier === '../config-manager.js' ||
    specifier.endsWith('/config-manager.js')
  ) {
    return {
      shortCircuit: true,
      url: new URL('./filesystem-runtime-config-stub.mjs', import.meta.url).href,
    };
  }
  if (
    specifier.startsWith('.') &&
    specifier.endsWith('.js') &&
    context.parentURL?.includes('/packages/mcp-compat/src/')
  ) {
    try {
      return await nextResolve(specifier, context);
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND') {
        return nextResolve(specifier.replace(/\.js$/, '.ts'), context);
      }
      throw error;
    }
  }
  return nextResolve(specifier, context);
}
