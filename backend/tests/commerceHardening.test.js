import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { escapeRegex } from '../utils/regex.js';
import { resolveUserRoleKey, DEFAULT_ROLES } from '../services/rbacService.js';
import { isUserAccountActive, admin, requireRoles } from '../middlewares/auth.js';
import inventoryService, { sortBatchesFEFO } from '../services/inventoryService.js';
import { isValidRoomCode, toSocketRoom } from '../utils/familyRoomValidation.js';

function createMockRes() {
  const res = { statusCode: 200, payload: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.payload = body;
    return res;
  };
  return res;
}

describe('escapeRegex utility', () => {
  it('escapes regex metacharacters and caps length at 100', () => {
    assert.equal(escapeRegex('(a+)+$[test].*?'), '\\(a\\+\\)\\+\\$\\[test\\]\\.\\*\\?');
    assert.equal(escapeRegex('a'.repeat(150)).length, 100);
    assert.equal(escapeRegex(''), '');
  });
});

describe('RBAC & Auth Middleware hardening', () => {
  it('registers shipper role with delivery permissions and resolves role key safely', () => {
    const shipperRole = DEFAULT_ROLES.find((r) => r.key === 'shipper');
    assert.ok(shipperRole, 'shipper role must exist in DEFAULT_ROLES');
    assert.ok(shipperRole.permissions.includes('delivery.read'));
    assert.ok(shipperRole.permissions.includes('delivery.write'));
    assert.equal(resolveUserRoleKey({ role_id: 6 }), 'shipper');
    assert.equal(resolveUserRoleKey({ role_id: 3, role_key: 'shipper' }), 'shipper');
    assert.equal(resolveUserRoleKey({ role_id: 3 }), 'customer');
  });

  it('rejects locked or inactive user accounts', () => {
    assert.equal(isUserAccountActive({ is_active: true, status: 'ACTIVE' }), true);
    assert.equal(isUserAccountActive({ is_active: false, status: 'ACTIVE' }), false);
    assert.equal(isUserAccountActive({ is_active: true, status: 'LOCKED' }), false);
    assert.equal(isUserAccountActive({ is_active: true, status: 'INACTIVE' }), false);
    assert.equal(isUserAccountActive(null), false);
  });

  it('admin middleware blocks both customer and shipper roles', () => {
    for (const user of [
      { role_id: 3, role_key: 'customer' },
      { role_id: 6, role_key: 'shipper' },
    ]) {
      let calledNext = false;
      const res = createMockRes();
      admin({ user }, res, () => {
        calledNext = true;
      });
      assert.equal(calledNext, false);
      assert.equal(res.statusCode, 403);
    }

    let adminNext = false;
    const okRes = createMockRes();
    admin({ user: { role_id: 1, role_key: 'super_admin' } }, okRes, () => {
      adminNext = true;
    });
    assert.equal(adminNext, true);
  });

  it('requireRoles allows shipper on delivery endpoints while blocking customer', () => {
    const mw = requireRoles('super_admin', 'admin', 'manager', 'staff', 'shipper');

    let shipperNext = false;
    mw({ user: { role_id: 6, role_key: 'shipper' } }, createMockRes(), () => {
      shipperNext = true;
    });
    assert.equal(shipperNext, true);

    let customerNext = false;
    const custRes = createMockRes();
    mw({ user: { role_id: 3, role_key: 'customer' } }, custRes, () => {
      customerNext = true;
    });
    assert.equal(customerNext, false);
    assert.equal(custRes.statusCode, 403);
  });
});

describe('InventoryService negative/invalid quantity hardening', () => {
  it('rejects negative quantity in deductInventoryForOrder (blocks stock inflation)', async () => {
    await assert.rejects(
      () =>
        inventoryService.deductInventoryForOrder(
          [{ branch_product_id: '507f1f77bcf86cd799439011', quantity: -10 }],
          '507f1f77bcf86cd799439012'
        ),
      (err) => err && (err.status === 400 || /số lượng|quantity/i.test(err.message))
    );
  });

  it('rejects zero, float, and missing branch_product_id in deductInventoryForOrder', async () => {
    await assert.rejects(
      () =>
        inventoryService.deductInventoryForOrder(
          [{ branch_product_id: '507f1f77bcf86cd799439011', quantity: 0 }],
          '507f1f77bcf86cd799439012'
        )
    );
    await assert.rejects(
      () =>
        inventoryService.deductInventoryForOrder(
          [{ branch_product_id: '507f1f77bcf86cd799439011', quantity: 1.5 }],
          '507f1f77bcf86cd799439012'
        )
    );
    await assert.rejects(
      () =>
        inventoryService.deductInventoryForOrder(
          [{ quantity: 2 }],
          '507f1f77bcf86cd799439012'
        )
    );
  });

  it('rejects non-positive quantity in deductStockFIFO', async () => {
    await assert.rejects(
      () => inventoryService.deductStockFIFO('507f1f77bcf86cd799439011', -5)
    );
    await assert.rejects(
      () => inventoryService.deductStockFIFO('507f1f77bcf86cd799439011', 0)
    );
  });

  it('sorts dated batches ahead of null-expiry batches in true FEFO order', () => {
    const sorted = sortBatchesFEFO([
      { batch_code: 'NO_EXP_OLD', exp_date: null, received_date: '2026-01-01T00:00:00Z' },
      { batch_code: 'EXP_LATER', exp_date: '2027-06-01T00:00:00Z', received_date: '2026-03-01T00:00:00Z' },
      { batch_code: 'EXP_SOON', exp_date: '2026-12-20T00:00:00Z', received_date: '2026-05-01T00:00:00Z' },
      { batch_code: 'NO_EXP_NEW', exp_date: null, received_date: '2026-04-01T00:00:00Z' },
    ]);
    assert.deepEqual(
      sorted.map((b) => b.batch_code),
      ['EXP_SOON', 'EXP_LATER', 'NO_EXP_OLD', 'NO_EXP_NEW']
    );
  });
});

describe('Family Cart Socket room namespace isolation', () => {
  it('blocks private user_ room prefixes and invalid characters', () => {
    assert.equal(isValidRoomCode('user_507f1f77bcf86cd799439011'), false);
    assert.equal(isValidRoomCode('USER_admin'), false);
    assert.equal(isValidRoomCode('../etc/passwd'), false);
    assert.equal(isValidRoomCode('a'), false);
    assert.equal(isValidRoomCode('FAMILY-2026_01'), true);
    assert.equal(toSocketRoom('FAMILY-2026_01'), 'family_cart:FAMILY-2026_01');
  });
});
