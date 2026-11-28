import { getSiteConfig } from '../config/site'

export function updateCanonicalLink(path: string) {
  // Base URL comes from the runtime site configuration (site.json, with
  // VITE_BASE_URL as fallback). When it is not configured, no canonical
  // link is emitted rather than pointing at a wrong default domain.
  const baseUrl = getSiteConfig().baseUrl

  let link = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null

  if (!baseUrl) {
    if (link) link.remove()
    return
  }

  if (!link) {
    link = document.createElement('link')
    link.rel = 'canonical'
    document.head.appendChild(link)
  }

  link.href = `${baseUrl}${path}`
}
