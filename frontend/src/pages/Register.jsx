import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth, homeFor } from '../context/AuthContext';

function validate(f) {
  const e = {};
  if (!f.name.trim()) e.name = 'Numele este obligatoriu.';
  if (!/^\S+@\S+\.\S+$/.test(f.email)) e.email = 'Adresa de email nu este validă.';
  if (f.password.length < 8 || !/[A-Za-z]/.test(f.password) || !/\d/.test(f.password)) {
    e.password = 'Minimum 8 caractere, cel puțin o literă și o cifră.';
  }
  if (f.role === 'SELLER' && !f.shopName.trim()) e.shopName = 'Numele magazinului este obligatoriu.';
  return e;
}

export default function Register() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'CUSTOMER', shopName: '' });
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [loading, setLoading] = useState(false);

  const change = e => setForm({ ...form, [e.target.name]: e.target.value });

  async function handleSubmit(e) {
    e.preventDefault();
    const v = validate(form);
    setErrors(v);
    if (Object.keys(v).length) return;

    setLoading(true);
    setServerError('');
    const body = {
      name: form.name.trim(),
      email: form.email.trim(),
      password: form.password,
      role: form.role,
      ...(form.role === 'SELLER' && { shopName: form.shopName.trim() }),
    };
    try {
      const u = await register(body);
      navigate(homeFor(u.role));
    } catch (err) {
      if (err.status === 409) setServerError('Există deja un cont cu acest email.');
      else {
        setErrors(err.fieldErrors());
        setServerError(err.message);
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-page">
      <form onSubmit={handleSubmit} className="card form" noValidate>
        <div className="logo">✨</div>
        <h1 className="auth-title">Cont nou</h1>
        <p className="subtitle">Alege cum vrei să folosești Marketplace</p>

        <div className="segmented">
          <button type="button" className={form.role === 'CUSTOMER' ? 'active' : ''}
                  onClick={() => setForm({ ...form, role: 'CUSTOMER' })}>🛒 Cumpăr</button>
          <button type="button" className={form.role === 'SELLER' ? 'active' : ''}
                  onClick={() => setForm({ ...form, role: 'SELLER' })}>🏪 Vând</button>
        </div>

        <label>Nume <input name="name" value={form.name} onChange={change} /></label>
        {errors.name && <p className="error">{errors.name}</p>}

        {form.role === 'SELLER' && (
          <>
            <label>Numele magazinului <input name="shopName" value={form.shopName} onChange={change} /></label>
            {errors.shopName && <p className="error">{errors.shopName}</p>}
          </>
        )}

        <label>Email <input name="email" type="email" autoComplete="email" value={form.email} onChange={change} /></label>
        {errors.email && <p className="error">{errors.email}</p>}

        <label>Parolă <span className="hint">minimum 8 caractere, o literă și o cifră</span>
          <input name="password" type="password" autoComplete="new-password" value={form.password} onChange={change} />
        </label>
        {errors.password && <p className="error">{errors.password}</p>}

        {serverError && <p className="alert">{serverError}</p>}

        <button disabled={loading}>{loading ? 'Se creează contul...' : 'Creează contul'}</button>
        <p className="form-footer">Ai deja cont? <Link to="/login">Intră în cont</Link></p>
      </form>
    </div>
  );
}