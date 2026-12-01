import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api/client';

const empty = { title: '', description: '', price: '', stock: '', categoryId: '' };

const parsePrice = value => Number(String(value).replace(',', '.'));

function toForm(p) {
  return {
    title: p.title,
    description: p.description ?? '',
    price: String(p.priceCents / 100),
    stock: String(p.stock),
    categoryId: String(p.category?.id ?? ''),
  };
}

function validate(f) {
  const e = {};
  if (!f.title.trim()) e.title = 'Titlul este obligatoriu.';
  else if (f.title.trim().length > 200) e.title = 'Maximum 200 de caractere.';
  const price = parsePrice(f.price);
  if (!Number.isFinite(price) || price <= 0) e.priceCents = 'Prețul trebuie să fie mai mare ca 0.';
  const stock = Number(f.stock);
  if (f.stock === '' || !Number.isInteger(stock) || stock < 0) e.stock = 'Stocul trebuie să fie un număr întreg ≥ 0.';
  if (!f.categoryId) e.categoryId = 'Alege o categorie.';
  return e;
}

export default function ProductForm() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const location = useLocation();

  const [form, setForm] = useState(empty);
  const [categories, setCategories] = useState([]);
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const cats = await api('/categories');
        let product = null;
        if (isEdit) {
          // produsul vine din listă; dacă s-a dat refresh, îl cerem de la server
          product = location.state?.product ?? (await api(`/seller/products/${id}`));
        }
        if (cancelled) return;
        setCategories(cats.items);
        if (product) setForm(toForm(product));
      } catch (err) {
        if (!cancelled) setServerError(err.status === 404 ? 'Produsul nu a fost găsit.' : err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [id, isEdit, location.state]);

  const change = e => setForm({ ...form, [e.target.name]: e.target.value });

  async function handleSubmit(e) {
    e.preventDefault();
    const v = validate(form);
    setErrors(v);
    if (Object.keys(v).length) return;

    setSaving(true);
    setServerError('');
    const body = {
      title: form.title.trim(),
      priceCents: Math.round(parsePrice(form.price) * 100),
      stock: Number(form.stock),
      categoryId: Number(form.categoryId),
    };
    if (form.description.trim()) body.description = form.description.trim();

    try {
      await api(isEdit ? `/seller/products/${id}` : '/seller/products', {
        method: isEdit ? 'PATCH' : 'POST',
        body,
      });
      navigate('/seller/products');
    } catch (err) {
      setErrors(err.fieldErrors());
      setServerError(err.status === 400 ? 'Verifică câmpurile marcate.' : err.message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="state"><div className="spinner" />Se încarcă...</div>;

  return (
    <form onSubmit={handleSubmit} className="card form" noValidate>
      <h1>{isEdit ? 'Editează produsul' : 'Produs nou'}</h1>

      <label>Titlu <input name="title" value={form.title} onChange={change} /></label>
      {errors.title && <p className="error">{errors.title}</p>}

      <label>Descriere <span className="hint">opțional</span>
        <textarea name="description" value={form.description} onChange={change} />
      </label>

      <label>Preț (lei)
        <input name="price" inputMode="decimal" placeholder="ex. 129,99" value={form.price} onChange={change} />
      </label>
      {errors.priceCents && <p className="error">{errors.priceCents}</p>}

      <label>Stoc <input name="stock" type="number" min="0" value={form.stock} onChange={change} /></label>
      {errors.stock && <p className="error">{errors.stock}</p>}

      <label>Categorie
        <select name="categoryId" value={form.categoryId} onChange={change}>
          <option value="">-- alege --</option>
          {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {errors.categoryId && <p className="error">{errors.categoryId}</p>}

      {serverError && <p className="alert">{serverError}</p>}

      <div className="form-actions">
        <Link to="/seller/products" className="btn btn-outline">Renunță</Link>
        <button disabled={saving}>{saving ? 'Se salvează...' : 'Salvează'}</button>
      </div>
    </form>
  );
}