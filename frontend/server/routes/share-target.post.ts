/**
 * Shares are handled by the Service Worker and must not reach the server. If one does
 * (no active worker yet), drop it: the body is plaintext, so it is neither read nor logged.
 */
export default defineEventHandler(event => sendRedirect(event, '/chat?share=unavailable', 303))
