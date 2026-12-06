# Rendering TODO List

This document records rendering decisions that are intentionally unresolved. An item in this file is not authorization to implement it; each item still requires an explicit contract, tests, and source-path approval before production code changes.

## Resource dispose-listener failure semantics

**Status:** C0 implemented on 2026-11-01; explicit synchronous retry is available. Automatic retry scheduling remains deferred below.

### Current contract

- `cleanupState` is `not-started | running | failed | complete`. `disposed` means normal use has ended; it does not prove cleanup completed.
- The first cleanup call captures registered tasks. Each remaining task runs at most once per explicit call. Independent listener failures do not prevent other independent tasks from running.
- Successful tasks are removed; failed tasks retain their original cause in `CleanupFailureError`. CPU cleanup begins only after every registered task completes; CPU failure is itself retryable without replaying completed listeners.
- Unsubscribing before cleanup starts cancels registration. Unsubscribing after capture cannot erase a pending obligation. Registered tasks must be synchronous and safe to retry; an async callback is not supported even though TypeScript's `void` permits one.
- Resource synchronous reentry is a no-op; owners must inspect `cleanupState`. Manager/coordinator reentry reports unfinished work, so a normal return cannot move an upper-layer cursor past an in-flight GPU operation.
- A failed final Scene release keeps the Resource reference count at zero. Scene retains cleanup responsibility separately and exposes `retryPendingCleanup()`; retries never decrement the same reference twice.
- GPU Managers preserve per-object progress. WebGL1RenderTargetManager keeps current and retired framebuffer groups. Context loss abandons old-generation records without later deleting their handles.
- After a failure, callers must explicitly retain the owner and retry `dispose()` (or the Scene pending-cleanup API). This does not restore usability or promise eventual success.
- WebGL1RenderTargetManager owns the framebuffer objects and tracks which texture and depth storage each framebuffer uses. Releasing a target deletes its FBO and removes those dependencies. WebGL1TextureManager and WebGL1DepthBufferManager own and release the underlying GPU storage.

### Remaining boundaries

Construction failure followed by rollback failure, automatic retry queues/backoff, async cleanup, attempt limits, and Engine shutdown exhaustion policies are not implemented by C0.

### Verification and search markers

Focused fault tests cover successful-task skipping, CPU retry, shared Scene counts, synchronous reentry, per-handle progress, retired groups and Backend composition. GL protocol fakes do not prove driver failure recovery.

`[resource-disposal-progress]` `[cleanup-dependency-barrier]` `[render-target-retired-cleanup]`

### Related files

- `src/rendering/core/Resource.ts`
- `src/rendering/core/errors/CleanupFailureError.ts`
- `src/rendering/scene/Scene.ts`
- `tests/unit/rendering/core/Resource.test.ts`
- `tests/unit/rendering/scene/Scene.test.ts`

## Retained scene cleanup failures and bounded retries

**Status:** Deferred; added to the future plan on 2026-10-08. Engine-owned retention and bounded automatic retries are intended follow-ups, not implemented behavior. C0 already provides explicit resumable Resource/Scene cleanup. The retry limit, scheduling, and terminal-failure policy still require a separate design decision and source-path approval.

### Current behavior and prerequisite

- `EngineSceneSlot.setScene()` commits the new Scene/Camera pair before attempting to dispose the previous Scene. A previous-scene cleanup failure does not undo that commit or become a scene-installation exception.
- `lastCleanupFailure` records only the latest operation, Scene UUID, and cause. It does not deliberately retain the failed Scene or create a cleanup job; references retained indirectly by a cause are not an ownership mechanism.
- C0 `Scene.dispose()` and `Resource.dispose()` preserve unfinished cleanup and can resume explicitly. Callers distinguish closed-for-use `disposed` from `cleanupState === 'complete'`.
- Preserve the implemented [Resource dispose-listener failure semantics](#resource-dispose-listener-failure-semantics) when adding a scheduler. The Engine still needs an explicit queue owner.

### Required future design

1. Integrate the C0 resumable Scene/Resource contract without replaying completed tasks or decrementing shared Scene references twice. Only explicitly retry-safe work may be retried; automatic policy still needs classification and attempt limits.
2. Give failed cleanup work an explicit owner that retains the object and unfinished work, not just its UUID/error. Support failures from several retired Scenes without overwriting earlier cleanup responsibility; define deduplication, retention limits, and overflow behavior.
3. Define retryable failures, manual versus automatic triggers, a maximum attempt count (including whether the initial attempt counts), and scheduling/backoff. Prevent overlapping or synchronously reentrant attempts; do not busy-loop inside `setScene()` or block rendering while waiting.
4. Preserve scene handoff boundaries: during replacement, the current Scene remains installed until a valid latest candidate commits. After commit, cleanup failure must neither roll back the new pair nor make the Controller dispose it as a rejected candidate. Explicit clearing/Engine shutdown remain separate operations.
5. Define exhaustion handling and diagnostics: object identity, failed phase, attempts, and causes must remain observable. Decide when to keep rendering, refuse further switches, allow manual intervention, or stop the Engine. Reaching the limit, throwing an error, or dropping a reference must never be reported as successful resource cleanup.
6. Define cleanup ownership across Engine shutdown, context loss, and Backend disposal. Cancel or drain scheduled work according to that contract; stale work must not operate on obsolete GPU handles or release resources belonging to the current Scene. Release retained cleanup references after confirmed completion; unresolved work at shutdown needs an explicit terminal policy.

### Required verification

- Installing B succeeds even when cleanup of A fails; B remains installed and is not disposed by failure handling.
- Switching again to C does not lose unfinished cleanup for A or B; duplicate enqueue/reentrant callbacks do not duplicate ownership or cleanup work.
- A retry can finish the remaining work after a recoverable failure without replaying completed steps or double-releasing shared Resource references. `disposed === true` alone is not evidence of cleanup completion.
- A controllable scheduler proves eventual recovery, maximum-attempt exhaustion, non-retryable failure handling, no overlapping attempts, and the chosen notification sequence.
- Engine shutdown and context loss obey the chosen cancellation/draining and Backend ordering rules; successful cleanup releases retained references and stale callbacks cannot touch the active scene.

### Scope and search marker

This follows the existing Engine scene-cleanup TODO. It is separate from WebGL context restoration retries and uses C0 resumable cleanup as a prerequisite without claiming that it supplies an Engine queue or scheduler. Candidate-build cancellation cleanup is not silently included; its owner and any integration must be reviewed separately.

```text
TODO(scene-dispose-failure-policy)
```

### Related files

- `src/engine/EngineSceneSlot.ts`
- `src/engine.ts`
- `src/rendering/scene/Scene.ts`
- `src/rendering/core/Resource.ts`
- `tests/unit/engine/EngineSceneSlot.test.ts`
- `tests/unit/engine/hw2RenderMode.test.ts`
- `tests/unit/rendering/scene/Scene.test.ts`
- `tests/unit/rendering/core/Resource.test.ts`

## WebGL context restore retry policy

**Status:** Deferred and undecided. The current `WebGLContextLifecycle` reports a current restore failure as `restore-failed`, but it does not automatically call `restore()` again.

### Current behavior

- A browser `webglcontextrestored` event starts one engine-side restore attempt.
- If the current attempt fails in `restore()` or `onReady()`, the lifecycle records the failure, enters `restore-failed`, and notifies `onRestoreFailed(error)`.
- `onRestoreFailed` and `onSuppressedError` are notification hooks. Neither hook performs or schedules another restore attempt.
- A stale callback failure may be reported for diagnostics, but it cannot start a retry or overwrite a newer lifecycle state.
- No retry timer, retry counter, backoff policy, or public manual-retry entry point exists yet.

### Decisions required before implementation

- Decide whether recovery uses an explicit manual retry API, bounded automatic retries, or both.
- Decide which restore failures are retryable and which failures should remain terminal until external intervention.
- If automatic retry is allowed, define the maximum attempt count, delay/backoff policy, and whether jitter is required.
- Define how `dispose()`, a newer context-lost transition, and another browser restored event cancel or supersede an in-flight or scheduled retry.
- Define transactional cleanup for a partially rebuilt backend so one failed attempt cannot leak GPU resources into the next attempt.
- Define how the render loop, UI, logging, and telemetry observe retrying, final failure, and eventual recovery.
- Preserve `transitionVersion` authority: a retry originating from a stale callback must never mutate the current lifecycle.

### Required verification

Before implementing retries, add focused tests using a controllable scheduler for eventual success, maximum-attempt exhaustion, no overlapping attempts, cancellation by `dispose()`, supersession by a newer lost/restored transition, partial-rebuild cleanup, and the resulting `state`/`lastFailure`/notification sequence.

### Search marker

```text
TODO(webgl-context-restore-retry-policy)
```

### Related files

- `src/rendering/backend/webgl1/WebGLContextLifecycle.ts`
- `tests/unit/rendering/backend/webgl1/WebGLContextLifecycle.test.ts`
- future `src/rendering/backend/webgl1/WebGL1Backend.ts`
- future backend and browser context-recovery tests

## Camera view-matrix cache

**Status:** Deferred; recorded on 2026-10-08. This is a future optimization to discuss, not an approved implementation change. The current mouse-panning work does not change Camera or RenderListBuilder.

### Current behavior

- `SceneNode` already caches the camera world matrix. `RenderListBuilder.build()` still computes its inverse for each view extraction, even if that world matrix has not changed.
- An active, ready `Renderer.render()` builds one ViewState and shares it across its Passes. The inverse is not recomputed for every Mesh; several render/view extractions can still perform several inversions.
- Repeated inversion of an unchanged matrix is redundant, but no benchmark currently establishes it as a bottleneck.

### Candidate design and decisions

- Consider a Camera-owned view-matrix cache exposed through a copying interface such as `copyViewMatrixTo(out)`, with the inverse recomputed only when the camera world version changes.
- Update the camera and ancestor world matrices before checking `worldVersion`. Local `Transform.version` alone misses parent movement and reparenting.
- Publish the cached inverse and its observed version only after inversion and finite-value validation succeed. A singular or invalid current world matrix must not return an old view matrix as if it were current.
- Keep Builder's independent, frozen per-extraction ViewState. Caching a computation and preserving a frame snapshot are separate responsibilities; do not expose a mutable internal cache to Passes.
- Decide the error ownership, exact interface, and whether measurements justify the cache before approving implementation paths. Do not simply copy Three.js r177's stored `matrixWorldInverse`: its update methods still run inversion on each call rather than checking our `worldVersion`.

### Required verification

Verify reuse for an unchanged world version, invalidation after local/ancestor changes and reparenting, unchanged view after projection-only edits, failure and recovery for singular/non-finite transforms, and isolation of previously returned snapshots and output buffers. If reduced inversion work is claimed, verify that separately from numerical equality; equal matrices alone do not prove cache reuse.

### Search marker and related files

```text
TODO(camera-view-matrix-cache)
```

- `src/rendering/scene/cameras/Camera.ts`
- `src/rendering/scene/SceneNode.ts`
- `src/rendering/frame/RenderListBuilder.ts`
- `src/rendering/frame/ViewState.ts`
- `tests/unit/rendering/scene/cameras/PerspectiveCamera.test.ts`
- `tests/unit/rendering/frame/RenderListBuilder.test.ts`

## Geometry topology expansion

**Status:** Deferred. Geometry currently supports `points`, `triangles`, `lines`, `line-strip`, and `triangle-strip`.

### Trigger

Revisit this item only when a later homework or runtime feature actually requires another primitive topology. Starting FFT Ocean by itself is not a trigger: a fullscreen FFT Ocean pass can continue using triangles unless its concrete rendering design requires something else.

### Required implementation scope

Adding `line-loop`, `triangle-fan`, or another topology requires all of the following changes in the same tested batch:

1. extend `PrimitiveTopology`;
2. define and test its valid `drawCount` rules;
3. map it to the corresponding WebGL1 primitive enum in the backend;
4. add CPU Geometry tests and backend draw tests;
5. update or remove `TODO(geometry-topology-expansion)` only after the complete path exists.

Do not extend only the TypeScript union. Doing so would let CPU Geometry accept a topology that the backend may not be able to draw correctly.

### Search marker

```text
TODO(geometry-topology-expansion)
```

### Related files

- `src/rendering/resources/Geometry.ts`
- `tests/unit/rendering/resources/Geometry.test.ts`
- future WebGL1 topology mapping and backend draw tests
