import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import 'bootstrap/dist/css/bootstrap.min.css';
import 'bootstrap-icons/font/bootstrap-icons.css';
import 'bootstrap/dist/js/bootstrap.bundle.min.js';
import '@/styles/variables.css';
import '@/styles/global.css';
import App from '@/App';

try {
  const spaRedirect = window.sessionStorage.getItem('__examtrack_spa_redirect__');
  if (spaRedirect) {
    window.sessionStorage.removeItem('__examtrack_spa_redirect__');
    window.history.replaceState(null, '', spaRedirect);
  }
} catch {
  // Ignore storage access errors in restricted contexts
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
