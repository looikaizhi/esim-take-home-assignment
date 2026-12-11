import { useEffect, useState } from 'react';

/** The page is in the address after #, such as #/orders/<id>: [page, id]. */
export function useRoute(): [string, string | undefined] {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    addEventListener('hashchange', changed);
    return () => removeEventListener('hashchange', changed);
  }, []);
  const [page, id] = hash.replace(/^#\/?/, '').split('/');
  return [page || 'todo', id];
}

export function go(page: string, id?: string): void {
  location.hash = id ? `/${page}/${id}` : `/${page}`;
}
