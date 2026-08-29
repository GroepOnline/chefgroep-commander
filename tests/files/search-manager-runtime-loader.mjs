export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('/tools/filesystem.js')) {
    return {
      shortCircuit: true,
      url: new URL('./search-manager-filesystem-stub.mjs', import.meta.url).href,
    };
  }
  return nextResolve(specifier, context);
}
