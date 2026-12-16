// API tests for the portfolio CRUD backend.
//
//   npm test
//
// They run the real Express app against an in-memory MongoDB, so routing,
// the hand-rolled JWT, the admin gate and the CRUD factory all execute for
// real. No external database and no network needed.

process.env.JWT_SECRET = "test-secret-that-is-long-enough-to-pass-the-check";
process.env.JWT_EXPIRES_IN = "3600";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const app = require("../app");
const User = require("../models/user");

let mongo;
let server;
let base;
let adminToken;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { dbName: "portfolio-test" });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  for (const collection of await mongoose.connection.db.collections()) {
    await collection.deleteMany({});
  }
  const admin = new User({ name: "Eslam", email: "admin@example.com" });
  admin.setPassword("correct-horse-battery");
  await admin.save();
  adminToken = await login("admin@example.com", "correct-horse-battery");
});

async function call(method, path, { body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

async function login(email, password) {
  const res = await call("POST", "/api/auth/login", { body: { email, password } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.token;
}

const project = {
  title: "Handwritten Text Recognition",
  description: "React front end with a Flask and TensorFlow backend.",
  technologies: ["React", "Flask", "TensorFlow"],
  github: "https://github.com/Eslam8078/Handwritten-Text-Recognition",
};

// ---------------------------------------------------------------------------
// login
// ---------------------------------------------------------------------------

test("login returns a token and the admin profile for the right password", async () => {
  const res = await call("POST", "/api/auth/login", {
    body: { email: "admin@example.com", password: "correct-horse-battery" },
  });

  assert.equal(res.status, 200);
  assert.ok(res.body.token);
  assert.equal(res.body.user.email, "admin@example.com");
  assert.equal(res.body.user.passwordHash, undefined);
});

test("login is case insensitive on the email", async () => {
  const res = await call("POST", "/api/auth/login", {
    body: { email: "ADMIN@Example.com", password: "correct-horse-battery" },
  });
  assert.equal(res.status, 200);
});

test("a wrong password and an unknown account are both a plain 401", async () => {
  const wrong = await call("POST", "/api/auth/login", {
    body: { email: "admin@example.com", password: "nope" },
  });
  const unknown = await call("POST", "/api/auth/login", {
    body: { email: "someone@example.com", password: "correct-horse-battery" },
  });

  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.body.message, unknown.body.message);
});

test("login refuses an empty email or password", async () => {
  assert.equal((await call("POST", "/api/auth/login", { body: {} })).status, 400);
  assert.equal(
    (await call("POST", "/api/auth/login", { body: { email: "admin@example.com" } })).status,
    400
  );
});

test("a deactivated admin cannot log in", async () => {
  await User.updateOne({ email: "admin@example.com" }, { isActive: false });

  const res = await call("POST", "/api/auth/login", {
    body: { email: "admin@example.com", password: "correct-horse-battery" },
  });
  assert.equal(res.status, 401);
});

// ---------------------------------------------------------------------------
// token handling
// ---------------------------------------------------------------------------

test("the token opens the admin-only /api/auth/me route", async () => {
  const res = await call("GET", "/api/auth/me", { token: adminToken });
  assert.equal(res.status, 200);
  assert.equal(res.body.email, "admin@example.com");
});

test("no token, a malformed token and a tampered signature are all 401", async () => {
  assert.equal((await call("GET", "/api/auth/me")).status, 401);
  assert.equal((await call("GET", "/api/auth/me", { token: "not-a-token" })).status, 401);

  const [header, payload, signature] = adminToken.split(".");
  const forgedPayload = Buffer.from(
    JSON.stringify({ sub: new mongoose.Types.ObjectId().toString(), role: "admin", exp: Math.floor(Date.now() / 1000) + 600 })
  ).toString("base64url");
  const tampered = `${header}.${forgedPayload}.${signature}`;
  assert.equal((await call("GET", "/api/auth/me", { token: tampered })).status, 401);
});

test("an expired token is refused", async () => {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: new mongoose.Types.ObjectId().toString(),
      role: "admin",
      exp: Math.floor(Date.now() / 1000) - 60,
    })
  ).toString("base64url");
  const signature = crypto
    .createHmac("sha256", process.env.JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");

  const res = await call("GET", "/api/auth/me", { token: `${header}.${payload}.${signature}` });
  assert.equal(res.status, 401);
});

test("a token for a deleted user is refused", async () => {
  const token = await login("admin@example.com", "correct-horse-battery");
  await User.deleteMany({});

  const res = await call("GET", "/api/auth/me", { token });
  assert.equal(res.status, 401);
});

// ---------------------------------------------------------------------------
// public reads and the admin gate
// ---------------------------------------------------------------------------

test("the portfolio can be read without logging in", async () => {
  const res = await call("GET", "/api/projects");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, []);
});

test("writing needs a token", async () => {
  const res = await call("POST", "/api/projects", { body: project });
  assert.equal(res.status, 401);
  assert.equal(await require("../models/projects").countDocuments(), 0);
});

test("the public contact form can be posted without a token", async () => {
  const res = await call("POST", "/api/contact", {
    body: { name: "Recruiter", email: "hr@example.com", subject: "Hello", message: "Nice work" },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.unread, true);
});

test("the contact inbox needs a token", async () => {
  assert.equal((await call("GET", "/api/contact")).status, 401);
  assert.equal((await call("GET", "/api/contact", { token: adminToken })).status, 200);
});

// ---------------------------------------------------------------------------
// the CRUD cycle
// ---------------------------------------------------------------------------

test("a project can be created, read, updated and removed", async () => {
  const created = await call("POST", "/api/projects", { token: adminToken, body: project });
  assert.equal(created.status, 201);
  const id = created.body._id;

  const list = await call("GET", "/api/projects");
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].title, project.title);

  const one = await call("GET", `/api/projects/${id}`, { token: adminToken });
  assert.equal(one.status, 200);
  assert.deepEqual(one.body.technologies, project.technologies);

  const updated = await call("PUT", `/api/projects/${id}`, {
    token: adminToken,
    body: { title: "HTR - graduation project" },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.title, "HTR - graduation project");

  const removed = await call("DELETE", `/api/projects/${id}`, { token: adminToken });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.id, id);
});

test("a deleted project disappears from the list but is not lost", async () => {
  const created = await call("POST", "/api/projects", { token: adminToken, body: project });
  const id = created.body._id;
  await call("DELETE", `/api/projects/${id}`, { token: adminToken });

  const list = await call("GET", "/api/projects");
  assert.equal(list.body.length, 0);

  const one = await call("GET", `/api/projects/${id}`, { token: adminToken });
  assert.equal(one.status, 404);

  const stored = await require("../models/projects").findById(id);
  assert.equal(stored.isDeleted, true, "a delete is a soft delete");
});

test("a project without a title is refused with 400 and nothing is stored", async () => {
  const res = await call("POST", "/api/projects", {
    token: adminToken,
    body: { description: "no title here" },
  });
  assert.equal(res.status, 400);
  assert.equal(await require("../models/projects").countDocuments(), 0);
});

test("an unknown id is a 404 and a malformed id is a 400", async () => {
  const missing = await call("GET", `/api/projects/${new mongoose.Types.ObjectId()}`, {
    token: adminToken,
  });
  assert.equal(missing.status, 404);

  const malformed = await call("GET", "/api/projects/not-an-id", { token: adminToken });
  assert.equal(malformed.status, 400);
});

test("reading one project needs a token, unlike the public list", async () => {
  const created = await call("POST", "/api/projects", { token: adminToken, body: project });

  assert.equal((await call("GET", `/api/projects/${created.body._id}`)).status, 401);
  assert.equal(
    (await call("GET", `/api/projects/${created.body._id}`, { token: adminToken })).status,
    200
  );
});

test("updating or deleting an unknown project is a 404", async () => {
  const id = new mongoose.Types.ObjectId().toString();

  assert.equal(
    (await call("PUT", `/api/projects/${id}`, { token: adminToken, body: { title: "x" } })).status,
    404
  );
  assert.equal((await call("DELETE", `/api/projects/${id}`, { token: adminToken })).status, 404);
});

// ---------------------------------------------------------------------------
// contact inbox
// ---------------------------------------------------------------------------

test("a contact message can be marked as read and then deleted", async () => {
  const created = await call("POST", "/api/contact", {
    body: { name: "Recruiter", email: "hr@example.com", subject: "Hello", message: "Nice work" },
  });
  const id = created.body._id;

  const read = await call("PATCH", `/api/contact/${id}/read`, { token: adminToken });
  assert.equal(read.status, 200);
  assert.equal(read.body.unread, false);

  const removed = await call("DELETE", `/api/contact/${id}`, { token: adminToken });
  assert.equal(removed.status, 200);
  assert.equal((await call("GET", "/api/contact", { token: adminToken })).body.length, 0);
});

test("an unknown API route answers with a JSON 404 once you are authenticated", async () => {
  const res = await call("GET", "/api/nothing-here", { token: adminToken });
  assert.equal(res.status, 404);
  assert.equal(res.body.message, "Route not found");

  // Unauthenticated, the admin gate answers first, which is why the API
  // does not advertise which routes exist to anonymous callers.
  assert.equal((await call("GET", "/api/nothing-here")).status, 401);
});

test("responses carry the basic hardening headers", async () => {
  const res = await call("GET", "/api/projects");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});
