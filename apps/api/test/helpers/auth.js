import request from 'supertest';
import { TEST_PASSWORD } from './fixtures.js';

// Returns a supertest agent that carries the session cookie (available from phase 1).
export async function loginAs(app, user, password = TEST_PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email: user.email, password });
  if (res.status !== 200) throw new Error(`loginAs failed: ${res.status} ${res.text}`);
  return agent;
}
