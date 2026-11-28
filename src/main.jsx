import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import { purgeLegacyUnscopedOrderCache } from './utils/userScopedStorage'

// One-time cleanup: the old unscoped `nova_orders` localStorage key could
// hold another account's order/shipping/payment details from before this
// account-isolation fix. See userScopedStorage.js for why it's purged
// rather than migrated.
purgeLegacyUnscopedOrderCache();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
