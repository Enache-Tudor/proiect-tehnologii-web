
import { BrowserRouter, Routes, Route, Navigate, Link, NavLink, useNavigate } from 'react-router-dom';
import { AuthProvider, useAuth, homeFor } from './context/AuthContext';
import ProtectedRoute from './components/ProtectedRoute';

import Login from './pages/Login';
import Register from './pages/Register';
import SellerProducts from './pages/SellerProducts';
import ProductForm from './pages/ProductForm';

import Products from './pages/Products';
import Cart from './pages/Cart';
import MyOrders from './pages/MyOrders';

function Navbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  if (!user) return null;

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  return (
    <header className="navbar">
      <Link to={homeFor(user.role)} className="brand">
        🛍️ Marketplace
      </Link>

      <nav>
        {user.role === 'SELLER' && (
          <NavLink to="/seller/products">Produsele mele</NavLink>
        )}

        {user.role === 'CUSTOMER' && (
          <>
            <NavLink to="/products">Produse</NavLink>
            <NavLink to="/cart">Coș</NavLink>
            <NavLink to="/orders">Comenzile mele</NavLink>
          </>
        )}
      </nav>

      <div className="user-box">
        <span>{user.shopName || user.name}</span>
        <button className="btn-outline btn-sm" onClick={handleLogout}>
          Ieșire
        </button>
      </div>
    </header>
  );
}

function Home() {
  const { user, checking } = useAuth();

  if (checking) {
    return (
      <div className="state">
        <div className="spinner" />
      </div>
    );
  }

  return <Navigate to={user ? homeFor(user.role) : '/login'} replace />;
}

function NotFound() {
  return (
    <div className="card state">
      🔍 Pagina nu există.
      <Link to="/">Înapoi la pagina principală</Link>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Navbar />

        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />

          {/* Paginile vanzatorului */}
          <Route element={<ProtectedRoute roles={['SELLER']} />}>
            <Route path="/seller/products" element={<SellerProducts />} />
            <Route path="/seller/products/new" element={<ProductForm />} />
            <Route path="/seller/products/:id/edit" element={<ProductForm />} />
          </Route>

          {/* Paginile clientului */}
          <Route element={<ProtectedRoute roles={['CUSTOMER']} />}>
            <Route path="/products" element={<Products />} />
            <Route path="/cart" element={<Cart />} />
            <Route path="/orders" element={<MyOrders />} />
          </Route>

          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
