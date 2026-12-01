import { test, expect } from '@playwright/test';

async function login(page, email, password) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Parolă').fill(password);
  await page.getByRole('button', { name: 'Intră în cont' }).click();
}

test('vânzătorul se loghează, adaugă un produs și îl vede în listă', async ({ page }) => {
  const title = `Produs E2E ${Date.now()}`; // nume unic la fiecare rulare

  await login(page, 'seller1@example.com', 'Seller123!');
  await expect(page).toHaveURL(/\/seller\/products$/);

  await page.getByRole('link', { name: '+ Adaugă produs' }).click();
  await page.getByLabel('Titlu').fill(title);
  await page.getByLabel('Preț (lei)').fill('129,99');
  await page.getByLabel('Stoc').fill('10');
  await page.getByLabel('Categorie').selectOption({ label: 'Electronics' });
  await page.getByRole('button', { name: 'Salvează' }).click();

  await expect(page).toHaveURL(/\/seller\/products$/);
  await expect(page.getByText(title)).toBeVisible();
});

test('clientul nu poate intra pe paginile vânzătorului', async ({ page }) => {
  await login(page, 'customer1@example.com', 'Customer123!');
  await page.goto('/seller/products');
  await expect(page).not.toHaveURL(/\/seller\//);
});