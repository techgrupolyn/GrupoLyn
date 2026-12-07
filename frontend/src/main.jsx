import './ceo-dashboard/cross-sso-capture.mjs';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import CrossSsoBoundary from './ceo-dashboard/CrossSsoBoundary.jsx';
import ClubSsoLogin from './ceo-dashboard/ClubSsoLogin.jsx';
import { ErrorBoundary } from './ErrorBoundary.jsx';
import './index.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary><CrossSsoBoundary>
      {new URLSearchParams(window.location.search).get('club_sso') === '1' ? <ClubSsoLogin /> : <App />}
    </CrossSsoBoundary></ErrorBoundary>
  </StrictMode>
);
