import test from "node:test";
import assert from "node:assert/strict";
import { ownsJob, publicJob } from "./src/jobOwner.js";

test("a saved job record never contains the visitor id", () => {
  const job = { id: "a", uid: "visitor-123" };
  const saved = publicJob(job);
  assert.ok(!JSON.stringify(saved).includes("visitor-123"));
  assert.equal(job.uid, "visitor-123", "the live job is left alone");
  assert.deepEqual(publicJob(saved), saved, "saving a restored job does not hash twice");
});

test("only the visitor who started a job owns it, before and after a restore", () => {
  const job = { id: "a", uid: "visitor-123" };
  const restored = publicJob(job);
  for (const j of [job, restored]) {
    assert.equal(ownsJob(j, "visitor-123"), true);
    assert.equal(ownsJob(j, "someone-else"), false);
    assert.equal(ownsJob(j, ""), false);
  }
  assert.equal(ownsJob(restored, restored.uid), false, "the published hash is not a key");
  assert.equal(ownsJob({ id: "b", uid: "" }, "anyone"), true);
});
