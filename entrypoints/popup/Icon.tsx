import React from 'react';
type IconName='chevron'|'settings'|'arrow'|'check'|'close'|'image'|'folder'|'edit'|'link'|'refresh'|'more'|'book'|'info'|'sun'|'moon'|'external'|'alert'|'file'|'highlight';
export function Icon({name,size=18}:{name:IconName,size?:number}) {
 const paths:Record<IconName,React.ReactNode>={
  chevron:<path d="m8 10 4 4 4-4"/>,settings:<><path d="m9 3-1 3-3 1-2 5 2 5 3 1 1 3h6l1-3 3-1 2-5-2-5-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/></>,
  arrow:<path d="M5 12h14m-5-5 5 5-5 5"/>,check:<path d="m5 12 4 4L19 6"/>,close:<path d="m6 6 12 12M6 18 18 6"/>,
  image:<><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1"/><path d="m4 17 5-5 4 4 3-3 5 5"/></>,
  folder:<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11H3Z"/>,edit:<><path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14Z"/></>,
  link:<><path d="m9 15 6-6M8 17l-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0M16 7l1-1a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" transform="translate(1 1) scale(.9)"/></>,
  refresh:<><path d="M20 10a8 8 0 1 0-2 8M20 4v6h-6"/></>,more:<><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  book:<><path d="M4 4h6l2 2 2-2h6v15h-6l-2 2-2-2H4ZM12 6v15"/></>,info:<><circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/></>,
  sun:<><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/></>,
  moon:<path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10Z"/>,external:<><path d="M14 3h7v7m0-7L10 14M10 5H4v15h15v-6"/></>,
  alert:<><path d="m12 3 10 18H2Z"/><path d="M12 9v5m0 3v1"/></>,file:<><path d="M14 3H5v18h14V8ZM14 3v5h5M8 12h8m-8 4h6"/></>,
  highlight:<><path d="m14 3 7 7-9 9H5v-7Zm-8 9 6 6M3 22h11"/></>
 };
 return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
