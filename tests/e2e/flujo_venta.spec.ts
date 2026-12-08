import { expect, test } from '@playwright/test';

import {
  cleanupTestResources,
  createAdminClient,
  createTestUser,
  type TestUser,
  type TypedClient,
} from '../integration/helpers/supabase';

test.describe('E2E Expo Web: Flujo completo de venta', () => {
  let admin: TypedClient;
  let owner: TestUser;
  let kioscoId: string;

  test.beforeAll(async () => {
    admin = createAdminClient();
    owner = await createTestUser(admin, 'e2e-owner');

    const { data: kiosco, error } = await owner.client.rpc('crear_kiosco', {
      p_nombre: 'Kiosco E2E Playwright',
    });
    if (error || !kiosco) {
      throw new Error(`No se pudo crear kiosco E2E: ${error?.message}`);
    }
    kioscoId = kiosco.id;
  });

  test.afterAll(async () => {
    await cleanupTestResources(admin, {
      kioscoIds: kioscoId ? [kioscoId] : [],
      userIds: owner ? [owner.id] : [],
    });
  });

  test('login, abrir turno, crear producto, cobrar venta y verificar estadísticas actualizadas', async ({
    page,
  }) => {
    // 1. Login
    await page.goto('/');
    await expect(page.getByText('Iniciar sesión')).toBeVisible();

    await page.getByPlaceholder('caja@kiosco.com').fill(owner.email);
    await page.getByPlaceholder('••••••••').fill(owner.password);
    await page.getByRole('button', { name: 'Ingresar' }).click();

    // Llega a la pantalla principal de Caja con el banner de "Caja cerrada"
    await expect(page.getByText('Caja cerrada')).toBeVisible();

    // 2. Abrir turno de caja
    await page.getByRole('button', { name: 'Abrir caja' }).click();
    await expect(page.getByText('Registrá el efectivo inicial del turno')).toBeVisible();
    await page.getByPlaceholder('0,00', { exact: true }).last().fill('10000');
    await page.getByRole('button', { name: 'Abrir caja' }).last().click();

    await expect(page.getByText(/Turno abierto/)).toBeVisible();

    // 3. Agregar un producto nuevo desde la pantalla Productos
    await page.getByRole('button', { name: 'Productos' }).first().click();
    await expect(page.getByText('Stock, precios y códigos de barras del kiosco.')).toBeVisible();

    await page.getByRole('button', { name: 'Nuevo producto' }).click();
    await expect(page.getByText('Escaneá el código y completá el precio.')).toBeVisible();

    await page.getByPlaceholder('Coca-Cola 500 ml').fill('Alfajor Triple E2E');
    await page.getByPlaceholder('Bebidas, Golosinas…').fill('Golosinas');

    // Campos de Precio, Costo y Stock dentro del modal (el carrito en segundo plano
    // puede tener otros inputs con placeholder "0,00", por eso tomamos los dos últimos).
    const moneyInputs = page.getByPlaceholder('0,00', { exact: true });
    const moneyCount = await moneyInputs.count();
    await moneyInputs.nth(moneyCount - 2).fill('1500');
    await moneyInputs.nth(moneyCount - 1).fill('700');

    const stockInput = page.getByPlaceholder('0', { exact: true }).last();
    await stockInput.fill('10');

    await page.getByRole('button', { name: 'Crear producto' }).click();
    await expect(page.getByRole('button', { name: 'Editar Alfajor Triple E2E' })).toBeVisible();

    // 4. Volver a Caja, agregar el producto al carrito y completar la venta
    await page.getByRole('button', { name: 'Caja' }).first().click();
    const addProductBtn = page.getByLabel('Agregar Alfajor Triple E2E');
    await expect(addProductBtn).toBeVisible();

    await addProductBtn.click();
    await expect(page.getByRole('button', { name: 'Cobrar' })).toBeEnabled();

    await page.getByRole('button', { name: 'Cobrar' }).click();

    await expect(page.getByText('Venta registrada')).toBeVisible();
    await expect(page.getByText(/Ticket #1/)).toBeVisible();

    await page.getByRole('button', { name: 'Nueva venta' }).click();
    await expect(page.getByText('Venta registrada')).toBeHidden();

    // 5. Navegar a Estadísticas y verificar que la venta aparece reflejada
    await page.getByRole('button', { name: 'Estadísticas' }).first().click();
    await expect(page.getByText('Indicadores')).toBeVisible();
    await expect(page.getByText('1.500,00').first()).toBeVisible();
    await expect(page.getByText('Alfajor Triple E2E').first()).toBeVisible();
  });
});
