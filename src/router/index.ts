import { createRouter, createWebHistory } from 'vue-router'
import { routes } from './routes'
import { updateCanonicalLink } from '../utils/seo'

// Re-exported so callers keep importing the table from the router
// entry point; tests import './routes' directly to avoid constructing
// a browser-history router.
export { routes }

const router = createRouter({
  history: createWebHistory(),
  routes
})

// Add a global before-guard to update the canonical tag
router.beforeEach((to, _from, next) => {
  // Update the canonical link on route change
  updateCanonicalLink(to.path)
  next()
})

export default router
