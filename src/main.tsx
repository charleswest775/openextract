import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { noteWindowErrors } from './components/shared/CrashNotice';
import { watchFocus } from './lib/focus';

// Hearth fonts — Fraunces (display serif), Geist (body sans), IBM Plex Mono (captions/times)
import '@fontsource/fraunces/400.css';
import '@fontsource/fraunces/500.css';
import '@fontsource/fraunces/600.css';
import '@fontsource/fraunces/400-italic.css';
import '@fontsource/geist/400.css';
import '@fontsource/geist/500.css';
import '@fontsource/geist/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';

import './index.css';

// Lets CSS adapt the window chrome per platform (see .titlebar in index.css).
document.documentElement.classList.add(`platform-${window.openextract?.platform ?? 'web'}`);

// Errors nothing else caught go to the report's details (nothing is sent by itself).
noteWindowErrors();
watchFocus();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
