export function toProductDto(p) {
  return {
    id: p.id,
    title: p.title,
    description: p.description ?? null,
    priceCents: p.priceCents,
    stock: p.stock,
    status: p.status,
    category: p.category ? { id: p.category.id, name: p.category.name } : null,
    seller: p.seller ? { id: p.seller.id, shopName: p.seller.shopName } : null,
    createdAt: p.createdAt.toISOString(),
  };
}
