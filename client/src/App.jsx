import { Route, Routes } from 'react-router-dom';

import Layout from './components/layout/Layout';
import { ProtectedRoute } from './components/layout/Guards';
import Home from './pages/Home';
import Login from './pages/Login';
import Register from './pages/Register';
import Dashboard from './pages/Dashboard';
import PublicVerify from './pages/PublicVerify';

/** Placeholder until Task 4C builds the full shipment detail view. */
function ShipmentDetailPlaceholder() {
  return (
    <div className="page">
      <div className="container">
        <div className="card state-card">
          <h1>Shipment detail</h1>
          <p className="card-text">
            The timeline, reconciliation, evidence, and dispute views for this shipment are
            coming next.
          </p>
        </div>
      </div>
    </div>
  );
}

function NotFound() {
  return (
    <div className="page">
      <div className="container">
        <div className="card state-card">
          <h1>Page not found</h1>
          <p className="card-text">The page you asked for does not exist.</p>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/verify" element={<PublicVerify />} />
        <Route path="/verify/:token" element={<PublicVerify />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />

        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />

        <Route
          path="/shipments/:id"
          element={
            <ProtectedRoute>
              <ShipmentDetailPlaceholder />
            </ProtectedRoute>
          }
        />

        <Route path="*" element={<NotFound />} />
      </Routes>
    </Layout>
  );
}
