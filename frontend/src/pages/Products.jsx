
import { useEffect, useState } from 'react';
import { api, formatPrice } from '../api/client';

function Products() {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState(''); //pastreaza textul introdus de client
   const [sort, setSort] = useState('newest'); //retine ordinea aleasa de client; initial,produsele vor fi sortate de la cele mai noi
const [inStock, setInStock] = useState(false); //false înseamnă că filtrul nu este activat. true înseamnă că vrem doar produse aflate în stoc.
const [minPrice, setMinPrice] = useState('');
const [maxPrice, setMaxPrice] = useState('');
const [categories, setCategories] = useState([]);
const [categoryId, setCategoryId] = useState('');
const [page, setPage] = useState(1);
const [hasNextPage, setHasNextPage] = useState(false);

 
useEffect(() => {
    
  async function loadProducts() {
    setLoading(true);
    setError('');

    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '20',
        q: search,
        sort: sort,
        inStock: String(inStock)
      });

      if (minPrice !== '') {
        params.set('minPrice', String(Math.round(Number(minPrice) * 100)));
      }

      if (maxPrice !== '') {
        params.set('maxPrice', String(Math.round(Number(maxPrice) * 100)));
      }

      if (categoryId !== '') {
  params.set('categoryId', categoryId);
}

      const data = await api(`/products?${params}`);
      setProducts(data.items);
      setHasNextPage(data.items.length === 20);
    } catch (err) {
      setError(err.message);
      setProducts([]);
        setHasNextPage(false);
    } finally {
      setLoading(false);
    }
  }

  loadProducts();
}, [search, sort, inStock, minPrice, maxPrice,categoryId,page]);

useEffect(() => {
  setPage(1);
}, [search, sort, inStock, minPrice, maxPrice, categoryId]);

useEffect(() => {
  async function loadCategories() {
    try {
      const data = await api('/categories');
      setCategories(data.items);
    } catch (err) {
      setError(err.message);
    }
  }

  loadCategories();
}, []);

async function addToCart(productId) {
  try {
    await api(`/cart/items/${productId}`, {
      method: 'PUT',
      body: { qty: 1 }
    });

    alert('Produs adăugat în coș!');
  } catch (err) {
    alert(err.message);
  }
}
 
  return (
    <div>
      <h1>Produse disponibile</h1>

      <input
  type="text"
  placeholder="Caută produse..."
  value={search}
  onChange={(e) => setSearch(e.target.value)}
/>

<select value={sort} onChange={(e) => setSort(e.target.value)}>
  <option value="newest">Cele mai noi</option>
  <option value="price_asc">Preț crescător</option>
  <option value="price_desc">Preț descrescător</option>
  <option value="title_asc">Nume A-Z</option>
</select>

<select
  value={categoryId}
  onChange={(e) => setCategoryId(e.target.value)}
>
  <option value="">Toate categoriile</option>

  {categories.map((category) => (
    <option key={category.id} value={category.id}>
      {category.name}
    </option>
  ))}
</select>

<label>
  <input
    type="checkbox"
    checked={inStock}
    onChange={(e) => setInStock(e.target.checked)}
  />
  Doar produse în stoc
</label>

<input
  type="number"
  min="0"
  placeholder="Preț minim (lei)"
  value={minPrice}
  onChange={(e) => setMinPrice(e.target.value)}
/>

<input
  type="number"
  min="0"
  placeholder="Preț maxim (lei)"
  value={maxPrice}
  onChange={(e) => setMaxPrice(e.target.value)}
/>

{loading && <p>Se încarcă produsele...</p>}
{error && <p className="alert">{error}</p>}

{!loading && !error && products.length === 0 && (
  <p>Nu au fost găsite produse.</p>
)}

      {products.map((product) => (
        <div className="card" key={product.id}>
          <h3>{product.title}</h3>
          <p>{product.description}</p>
          <p>Preț: {formatPrice(product.priceCents)}</p>
          <p>Stoc: {product.stock}</p>
          <p>Categorie: {product.category?.name}</p>

          <button
            disabled={product.stock === 0}
            onClick={() => addToCart(product.id)}
>
  Adaugă în coș
</button>
        </div>
      ))}

      <button
  disabled={page === 1 || loading}
  onClick={() => setPage(page - 1)}
>
  Anterior
</button>

<span> Pagina {page} </span>

<button
  disabled={!hasNextPage || loading}
  onClick={() => setPage(page + 1)}
>
  Următor
</button>
    </div>
  );
}

export default Products;
