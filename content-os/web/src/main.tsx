import { createRoot } from 'react-dom/client';
import '@fontsource/poppins/latin-500.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/ibm-plex-sans-arabic/arabic-400.css';
import '@fontsource/ibm-plex-sans-arabic/arabic-500.css';
import '@fontsource/ibm-plex-sans-arabic/arabic-700.css';
import './styles.css';
import { App } from './App.tsx';
import { drafts } from './draft.ts';

// Only the hosted page has `claude.hot`: it hands unsaved writing to the next version of the page.
const hot = (window as any).claude?.hot;
hot?.snapshot?.(() => ({ drafts }));
const start = (kept?: { drafts?: object }) => { Object.assign(drafts, kept?.drafts); createRoot(document.getElementById('root')!).render(<App />); };
if (hot?.ready) hot.ready(start); else start(hot?.data);
