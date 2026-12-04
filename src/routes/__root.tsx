import { HeadContent, Outlet, Scripts, createRootRoute } from '@tanstack/react-router'
import { name as workspaceName } from '../branding.json'
import { fontLinks } from '../base/font-head'
import { introCss, introGuardScript } from '../base/hydration/intro-guard'

// Hydration units (src/base/hydration/README.md): every page section and any
// root chrome sits in a HydrationUnit. Never set shellComponent, wrapInSuspense
// or pendingComponent on this root route.
export const Route = createRootRoute({
  head: () => ({ meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { title: workspaceName }] }),
  notFoundComponent: () => <h1>Not found</h1>,
  component: () => <html lang="en"><head>
    {fontLinks.map(link => <link key={link.href} {...link} />)}
    <link rel="stylesheet" href="/site/tokens.css" />
    <link rel="stylesheet" href="/app/base.css" />
    <link rel="stylesheet" href="/app/shell.css" />
    <link rel="stylesheet" href="/app/wall.css" />
    <HeadContent />
    <script dangerouslySetInnerHTML={{ __html: introGuardScript }} />
    <style>{introCss}</style>
  </head><body><Outlet /><Scripts /></body></html>,
})
