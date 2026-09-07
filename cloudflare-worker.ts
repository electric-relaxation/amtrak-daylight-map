// Only the two /amtrak-map routes in wrangler.cloudflare.jsonc reach this Worker.
export default {
  async fetch(
    request: Request,
    env: { ASSETS: { fetch: (request: Request) => Promise<Response> } },
  ) {
    const url = new URL(request.url);
    if (url.pathname === '/amtrak-map') {
      url.pathname += '/';
      return Response.redirect(url.toString(), 308);
    }
    return env.ASSETS.fetch(request);
  },
};
