
import { useEffect, useState, useRef } from 'react';
import { api, formatPrice } from '../api/client';

function Cart() {
  const [cart, setCart] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const orderKey = useRef(null);

  // Incarca produsele din cos
  async function loadCart() {
    setLoading(true);
    setError('');

    try {
      const data = await api('/cart');
      setCart(data);
    } catch (err) {
      setError(err.message);
      setCart(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadCart();
  }, []);

  // Modifica numarul de bucati sau sterge produsul
  async function changeQty(productId, qty) {
    setBusy(true);
    setError('');
    setMessage('');

    try {
      if (qty < 1) {
        await api(`/cart/items/${productId}`, {
          method: 'DELETE'
        });
      } else {
        await api(`/cart/items/${productId}`, {
          method: 'PUT',
          body: { qty }
        });
      }

      orderKey.current = null;
      await loadCart();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Goleste cosul
  async function clearCart() {
    setBusy(true);
    setError('');
    setMessage('');

    try {
      await api('/cart', { method: 'DELETE' });
      orderKey.current = null;
      await loadCart();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Plaseaza comanda
  async function placeOrder() {
    setBusy(true);
    setError('');
    setMessage('');

    if (!orderKey.current) {
      orderKey.current = crypto.randomUUID();
    }

    try {
      await api('/orders', {
        method: 'POST',
        headers: {
          'Idempotency-Key': orderKey.current
        }
      });

      orderKey.current = null;
      setMessage('Comanda a fost plasata cu succes!');
      await loadCart();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1>Cosul meu</h1>

      {loading && <p>Se incarca cosul...</p>}
      {error && <p className="alert">{error}</p>}
      {message && <p>{message}</p>}

      {!loading && cart && cart.items.length === 0 && (
        <p>Cosul este gol.</p>
      )}

      {!loading && cart && cart.items.map((item) => (
        <div className="card" key={item.productId}>
          <h3>{item.title}</h3>
          <p>Pret: {formatPrice(item.unitPriceCents)}</p>
          <p>Cantitate: {item.qty}</p>
          <p>Subtotal: {formatPrice(item.lineTotalCents)}</p>

          {!item.available && (
            <p>Produs indisponibil.</p>
          )}

          <button
            disabled={busy}
            onClick={() => changeQty(item.productId, item.qty - 1)}
          >
            -
          </button>

          <button
            disabled={busy || item.qty >= 100}
            onClick={() => changeQty(item.productId, item.qty + 1)}
          >
            +
          </button>

          <button
            disabled={busy}
            onClick={() => changeQty(item.productId, 0)}
          >
            Sterge
          </button>
        </div>
      ))}

      {!loading && cart && cart.items.length > 0 && (
        <div>
          <h3>Total: {formatPrice(cart.totalCents)}</h3>

          <button
            disabled={busy}
            onClick={clearCart}
          >
            Goleste cosul
          </button>

          <button
            disabled={busy || cart.items.some(item => !item.available)}
            onClick={placeOrder}
          >
            Plaseaza comanda
          </button>
        </div>
      )}
    </div>
  );
}

export default Cart;

