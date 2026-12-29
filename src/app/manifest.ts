import { MetadataRoute } from 'next'
import { SITE_URL } from '@/lib/site'
 
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Madame Dacosta Services',
    short_name: 'Mme Dacosta',
    description: 'La meilleure plateforme africaine de recrutement de personnel de maison',
    // id et scope fixés : sans eux, l'identité de l'application dépend de
    // start_url, et la changer un jour ferait d'elle une autre application.
    id: '/',
    start_url: '/',
    scope: '/',
    lang: 'fr',
    display: 'standalone',
    // Le site se déclare comme sa propre application liée : c'est ce qui
    // permet à Chrome Android de répondre, depuis un simple onglet, que
    // l'application est déjà installée (getInstalledRelatedApps), et à
    // l'écran d'installation obligatoire de ne pas la redemander.
    related_applications: [{ platform: 'webapp', url: `${SITE_URL}/manifest.webmanifest` }],
    background_color: '#FFFFFF',
    theme_color: '#B83A9C',
    icons: [
      {
        src: '/icon-192x192.png',
        sizes: '192x192',
        type: 'image/png',
      },
      {
        src: '/icon-512x512.png',
        sizes: '512x512',
        type: 'image/png',
      },
    ],
  }
}
