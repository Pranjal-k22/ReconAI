import { UserAccount, hashPassword } from "../../src/models/UserAccount.js";
import { signUserToken } from "../../src/services/auth/tokenService.js";

/**
 * Persists a real UserAccount in the connected isolated test database
 * and returns a matching signed JWT. Keeps fail-closed account verification
 * active in real-MongoDB integration tests.
 */
export async function seedAndSignTestUser({
  userId,
  email = `${userId}@test.local`,
  role,
  tenantId = null,
  customerId = null,
  scopes = [],
  isActive = true,
  authVersion = 1
}) {
  const { hash, salt } = hashPassword("TestPass123!");
  await UserAccount.findOneAndUpdate(
    { userId },
    {
      $set: {
        email: email.toLowerCase(),
        passwordHash: hash,
        passwordSalt: salt,
        role,
        tenantId,
        customerId,
        scopes,
        isActive,
        authVersion
      }
    },
    { upsert: true, new: true }
  );

  return signUserToken({
    userId,
    role,
    tenantId,
    customerId,
    scopes,
    authVersion
  });
}
