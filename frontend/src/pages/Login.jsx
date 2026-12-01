import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth, homeFor } from '../context/AuthContext';

export default function Login() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  if (user) return <Navigate to={homeFor(user.role)} replace />;

  async function handleSubmit(e) {
    e.preventDefault();
    if (!email || !password) return setError('Completează email-ul și parola.');
    setLoading(true);
    setError('');
    try {
      const u = await login(email, password);
      navigate(homeFor(u.role));
    } catch (err) {
      if (err.status === 401) setError('Email sau parolă greșită.');
      else if (err.status === 429) setError('Prea multe încercări. Așteaptă un minut.');
      else if (err.status === 0 || err.status >= 500) setError('Serverul nu răspunde. Încearcă din nou mai târziu.');
      else setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page">
      <form onSubmit={handleSubmit} className="card form" noValidate>
        <div className="logo">🛍️</div>
        <h1 className="auth-title">Bine ai revenit!</h1>
        <p className="subtitle">Intră în contul tău de Marketplace</p>

        <label>Email
          <input type="email" placeholder="nume@exemplu.com" autoComplete="email"
                 value={email} onChange={e => setEmail(e.target.value)} />
        </label>

        <label>Parolă
          <input type="password" placeholder="••••••••" autoComplete="current-password"
                 value={password} onChange={e => setPassword(e.target.value)} />
        </label>

        {error && <p className="alert">{error}</p>}

        <button disabled={loading}>{loading ? 'Se încarcă...' : 'Intră în cont'}</button>
        <p className="form-footer">Nu ai cont? <Link to="/register">Creează unul</Link></p>
      </form>
    </div>
  );
}