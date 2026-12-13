import { Route, Routes } from 'react-router-dom';

import Layout from './components/layout/Layout';
import { AdminRoute, ProtectedRoute } from './components/layout/Guards';
import Home from './pages/Home';
import Login from './pages/Login';
import Register from './pages/Register';

function DashboardPlaceholder() {
  return (
    <div className="page">
      <div className="container">
        <div className="card state-card">
          <h1>Dashboard</h1>
          <p className="card-text">
            This is the signed-in user area. Feature pages will replace this placeholder.
          </p>
        </div>
      </div>
    </div>
  );
}

function AdminPlaceholder() {
  return (
    <div className="page">
      <div className="container">
        <div className="card state-card">
          <h1>Admin</h1>
          <p className="card-text">
            This is the administrator area. Administrative tools will replace this placeholder.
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
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />

        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <DashboardPlaceholder />
            </ProtectedRoute>
          }
        />

        <Route
          path="/admin"
          element={
            <AdminRoute>
              <AdminPlaceholder />
            </AdminRoute>
          }
        />

        <Route path="*" element={<NotFound />} />
      </Routes>
    </Layout>
  );
}
