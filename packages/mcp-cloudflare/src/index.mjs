import { workerFetch } from './server.mjs';

export default {
  fetch(request, env, ctx) {
    return workerFetch(request, env, ctx);
  },
};
