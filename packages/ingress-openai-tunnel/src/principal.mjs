/**
 * Translate ingress identity to a Commander principal at the adapter edge.
 * OpenAI tunnel ids, API keys, and connector users never become protocol identity.
 */
export function translateIngressPrincipal(adapter) {
  const id = adapter?.id ? String(adapter.id) : 'ingress';
  return {
    id: `ingress:${id}`,
    kind: 'chatgpt',
  };
}
