import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatPrice } from '../api/client';

function StockBadge({ stock }) {
  if (stock === 0) return <span className="badge badge-out">Epuizat</span>;
  if (stock < 5) return <span className="badge badge-low">{stock} buc.</span>;
  return <span className="badge badge-ok">{stock} buc.</span>;
}

function StatusBadge({ status }) {
  return status === 'ACTIVE'
    ? <span className="badge badge-ok">Activ</span>
    : <span className="badge badge-archived">Arhivat</span>;
}

export default function SellerProducts() {
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    setLoading(true);
    setError('');
    const params = new URLSearchParams({ page, pageSize: 10 });
    if (status) params.set('status', status);
    api(`/seller/products?${params}`)
      .then(setData)
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, [page, status, reload]);

  async function changeStatus(product, archive) {
    if (archive && !window.confirm(`Arhivezi „${product.title}”? Nu va mai apărea în catalog.`)) return;
    setBusyId(product.id);
    try {
      if (archive) await api(`/seller/products/${product.id}`, { method: 'DELETE' });
      else await api(`/seller/products/${product.id}`, { method: 'PATCH', body: { status: 'ACTIVE' } });
      setReload(r => r + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Produsele mele</h1>
          <p>Gestionează produsele pe care le vinzi</p>
        </div>
        <Link to="/seller/products/new" className="btn">+ Adaugă produs</Link>
      </div>

      <div className="toolbar">
        <label>Status
          <select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}>
            <option value="">Toate</option>
            <option value="ACTIVE">Active</option>
            <option value="ARCHIVED">Arhivate</option>
          </select>
        </label>
        {data && !loading && <span className="muted">{data.total} produse</span>}
      </div>

      {loading && <div className="state"><div className="spinner" />Se încarcă produsele...</div>}

      {!loading && error && <p className="alert">{error}</p>}

      {!loading && !error && data?.items.length === 0 && (
        <div className="card state">📦 Nu ai produse aici. Adaugă primul produs!</div>
      )}

      {!loading && !error && data?.items.length > 0 && (
        <>
          <div className="card table-wrap">
            <table>
              <thead>
                <tr><th>Produs</th><th>Preț</th><th>Stoc</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>
                {data.items.map(p => (
                  <tr key={p.id}>
                    <td>
                      <div className="product-title">{p.title}</div>
                      <div className="muted small">{p.category?.name}</div>
                    </td>
                    <td className="price">{formatPrice(p.priceCents)}</td>
                    <td><StockBadge stock={p.stock} /></td>
                    <td><StatusBadge status={p.status} /></td>
                    <td>
                      <div className="row-actions">
                        <Link to={`/seller/products/${p.id}/edit`} state={{ product: p }}
                              className="btn btn-outline btn-sm">Editează</Link>
                        {p.status === 'ACTIVE' ? (
                          <button className="btn-danger btn-sm" disabled={busyId === p.id}
                                  onClick={() => changeStatus(p, true)}>Arhivează</button>
                        ) : (
                          <button className="btn-outline btn-sm" disabled={busyId === p.id}
                                  onClick={() => changeStatus(p, false)}>Reactivează</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="pagination">
            <button className="btn-outline btn-sm" disabled={page <= 1}
                    onClick={() => setPage(p => p - 1)}>← Înapoi</button>
            <span>Pagina {data.page} din {Math.max(1, data.totalPages)}</span>
            <button className="btn-outline btn-sm" disabled={page >= data.totalPages}
                    onClick={() => setPage(p => p + 1)}>Înainte →</button>
          </div>
        </>
      )}
    </div>
  );
}