export type Tab = { href: string; label: string };

const matches = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/**
 * Pestaña activa: la de `href` que coincide con la ruta de forma más larga, para que la pestaña base
 * («Resumen») no quede activa en sus hermanas. `undefined` si ninguna coincide.
 */
export function activeTab<T extends Tab>(pathname: string, tabs: T[]): T | undefined {
  return tabs
    .filter((t) => matches(pathname, t.href))
    .reduce<T | undefined>((best, t) => (!best || t.href.length > best.href.length ? t : best), undefined);
}
