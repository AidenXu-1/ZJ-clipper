import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './style.css';

// Chrome sizes the toolbar popup from its content. Only embedded previews may
// follow their containing viewport; doing that in a native popup creates a
// circular size calculation and leaves Chrome at its 25px minimum.
const extensionPage = location.protocol === 'chrome-extension:' || location.protocol === 'moz-extension:';
const popupViews = extensionPage ? chrome.extension?.getViews?.({ type: 'popup' }) : undefined;
document.documentElement.dataset.popupHost = extensionPage && (!popupViews || popupViews.includes(window)) ? 'native' : 'embedded';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
