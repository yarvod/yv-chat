import { useIncomingShare } from '../presentation/composables/useIncomingShare'

/** Claim a share before authentication redirects drop the query, then clean the URL. */
export default defineNuxtRouteMiddleware(to => {
  const { share, ...query } = to.query
  if (share === undefined) return
  if (typeof share === 'string') void useIncomingShare().receive(share)
  return navigateTo({ path: to.path, query, hash: to.hash }, { replace: true })
})
