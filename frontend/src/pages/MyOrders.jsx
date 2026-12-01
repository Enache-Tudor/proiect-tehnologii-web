
import { useEffect, useState } from 'react';
import { api, formatPrice } from '../api/client';

function MyOrders() {
  const [orders, setOrders] = useState([]);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Incarca lista comenzilor
  async function loadOrders() {
    setLoading(true);
    setError('');

    try {
      const data = await api('/orders');
      setOrders(data.items);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadOrders();
  }, []);

  // Afiseaza detaliile unei comenzi
  async function viewOrder(id) {
    try {
      setError('');
      const data = await api(`/orders/${id}`);
      setSelectedOrder(data);
    } catch (err) {
      setError(err.message);
    }
  }

  // Anuleaza comanda
  async function cancelOrder(id) {
    setBusy(true);
    setError('');

    try {
      await api(`/orders/${id}/cancel`, {
        method: 'POST',
        body: {}
      });

      const data = await api(`/orders/${id}`);
      setSelectedOrder(data);
      await loadOrders();

      alert('Comanda a fost anulata!');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Actualizeaza automat statusul la fiecare 3 secunde
  useEffect(() => {
    if (!selectedOrder || selectedOrder.isTerminal) return;

    let active = true;

    const interval = setInterval(async () => {
      try {
        const data = await api(`/orders/${selectedOrder.id}`);

        if (!active) return;

        setSelectedOrder(data);

        setOrders(prev => prev.map(order =>
          order.id === data.id
            ? { ...order, status: data.status }
            : order
        ));
      } catch (err) {
        if (active) setError(err.message);
      }
    }, 3000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [selectedOrder?.id, selectedOrder?.isTerminal]);

  return (
    <div>
      <h1>Comenzile mele</h1>

      {loading && <p>Se incarca comenzile...</p>}
      {error && <p className="alert">{error}</p>}

      {!loading && !error && orders.length === 0 && (
        <p>Nu ai plasat nicio comanda.</p>
      )}

      {!loading && orders.map((order) => (
        <div className="card" key={order.id}>
          <h3>Comanda #{order.id}</h3>
          <p>Status: {order.status}</p>
          <p>Total: {formatPrice(order.totalCents)}</p>

          <button onClick={() => viewOrder(order.id)}>
            Vezi detalii
          </button>
        </div>
      ))}

      {selectedOrder && (
        <div className="card">
          <h2>Detalii comanda #{selectedOrder.id}</h2>
          <p>Status: {selectedOrder.status}</p>

          {selectedOrder.items?.map((item, index) => (
            <p key={index}>
              {item.title} - {item.qty} buc.
            </p>
          ))}

          {selectedOrder.allowedTransitions?.includes('CANCELLED') && (
            <button
              disabled={busy}
              onClick={() => cancelOrder(selectedOrder.id)}
            >
              Anuleaza comanda
            </button>
          )}

          <button onClick={() => setSelectedOrder(null)}>
            Inchide detaliile
          </button>
        </div>
      )}
    </div>
  );
}

export default MyOrders;

