import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  createDevice,
  createUser,
  deleteDeviceForUser,
  getDeviceByEmailId,
  getDeviceForUser,
  getUserByEmail,
  getUserByVerificationTokenHash,
  listDevicesForUser,
  listRecentDeliveriesForUser,
  markDeviceUnregistered,
  markEmailVerified,
  recordDelivery,
  setVerificationToken,
  toPublicDevice,
  toPublicUser,
  updateDeviceToken,
} from "../src/db";
import { seedDevice, seedUser, uniqueEmail } from "./helpers";

describe("D1 queries: users", () => {
  it("creates users with normalised, unique, case-insensitive emails", async () => {
    const email = uniqueEmail("Case");
    const user = await createUser(env.DB, `  ${email.toUpperCase()} `, "hash");
    expect(user).not.toBeNull();
    expect(user!.email).toBe(email.toLowerCase());
    expect(user!.email_validated).toBe(0);
    expect(await createUser(env.DB, email, "other")).toBeNull();
    expect((await getUserByEmail(env.DB, email.toUpperCase()))!.id).toBe(user!.id);
  });

  it("stores and clears verification tokens", async () => {
    const { user } = await seedUser({ verified: false });
    await setVerificationToken(env.DB, user.id, "hash-" + user.id, 123);
    const found = await getUserByVerificationTokenHash(env.DB, "hash-" + user.id);
    expect(found).toMatchObject({ id: user.id, verification_token_expires_at: 123 });
    await markEmailVerified(env.DB, user.id);
    expect(await getUserByVerificationTokenHash(env.DB, "hash-" + user.id)).toBeNull();
    const updated = await getUserByEmail(env.DB, user.email);
    expect(updated!.email_validated).toBe(1);
  });

  it("serialises public users without secrets", async () => {
    const { user } = await seedUser();
    const pub = toPublicUser(user);
    expect(Object.keys(pub).sort()).toEqual(["createdAt", "email", "emailValidated", "id"]);
    expect(pub.emailValidated).toBe(true);
    expect(new Date(pub.createdAt).getTime()).not.toBeNaN();
  });
});

describe("D1 queries: devices and deliveries", () => {
  it("scopes device access to the owning user", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const device = await seedDevice(a.user.id);
    expect(await getDeviceForUser(env.DB, device.id, a.user.id)).not.toBeNull();
    expect(await getDeviceForUser(env.DB, device.id, b.user.id)).toBeNull();
    expect(await updateDeviceToken(env.DB, device.id, b.user.id, "stolen")).toBe(false);
    expect(await deleteDeviceForUser(env.DB, device.id, b.user.id)).toBe(false);
    expect(await updateDeviceToken(env.DB, device.id, a.user.id, "new-token")).toBe(true);
    expect((await getDeviceByEmailId(env.DB, device.email_id))!.device_token).toBe("new-token");
    expect(await deleteDeviceForUser(env.DB, device.id, a.user.id)).toBe(true);
    expect(await getDeviceByEmailId(env.DB, device.email_id)).toBeNull();
  });

  it("enforces unique delivery addresses", async () => {
    const { user } = await seedUser();
    const device = await seedDevice(user.id);
    expect(await createDevice(env.DB, user.id, "tok", device.email_id.toUpperCase())).toBeNull();
  });

  it("lists devices in creation order and hides tokens in the public shape", async () => {
    const { user } = await seedUser();
    const d1 = await seedDevice(user.id);
    const d2 = await seedDevice(user.id);
    const devices = await listDevicesForUser(env.DB, user.id);
    expect(devices.map((d) => d.id)).toEqual([d1.id, d2.id]);
    const pub = toPublicDevice(devices[0]!);
    expect(pub).not.toHaveProperty("deviceToken");
    expect(JSON.stringify(pub)).not.toContain(d1.device_token);
    await markDeviceUnregistered(env.DB, d1.id);
    expect(toPublicDevice((await listDevicesForUser(env.DB, user.id))[0]!).registered).toBe(false);
  });

  it("records deliveries and cascades on device deletion", async () => {
    const { user } = await seedUser();
    const device = await seedDevice(user.id);
    await recordDelivery(env.DB, { deviceId: device.id, filename: "a.pdf", contentType: "application/pdf", sizeBytes: 10, status: "delivered" });
    await recordDelivery(env.DB, {
      deviceId: device.id,
      filename: "b".repeat(400),
      contentType: "application/epub+zip",
      sizeBytes: 20,
      status: "failed",
      error: "e".repeat(800),
    });
    const deliveries = await listRecentDeliveriesForUser(env.DB, user.id);
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((d) => d.emailId === device.email_id)).toBe(true);
    const failed = deliveries.find((d) => d.status === "failed")!;
    expect(failed.filename).toHaveLength(255);
    expect(failed.error).toHaveLength(500);

    await deleteDeviceForUser(env.DB, device.id, user.id);
    expect(await listRecentDeliveriesForUser(env.DB, user.id)).toHaveLength(0);
  });

  it("cascades devices when a user is deleted", async () => {
    const { user } = await seedUser();
    const device = await seedDevice(user.id);
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
    expect(await getDeviceByEmailId(env.DB, device.email_id)).toBeNull();
  });
});
