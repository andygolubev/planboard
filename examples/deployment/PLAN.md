# Deploy the booking service {#plan}

## Description {#description}

Prepare a dry run for the reservations team. A small API handles weekend booking peaks and must preserve every confirmed reservation.

## Requirements and scope {#requirements}

Use local fixtures only. Record the release version, prove that a booking survives a restart and rehearse a rollback. Do not provision resources or contact a cloud account.

## Architecture {#architecture}

A stateless HTTP service accepts idempotent booking requests. The storage adapter enforces a unique reservation per room and date. A local traffic simulator exercises the rollout.

## Decisions and questions {#decisions}

:::decision id=infrastructure item=smoke
### Where should the API run?

The team has two engineers on call and a container image ready to ship.

#### AWS ECS {#ecs}

Recommended: true

Rationale: Managed scheduling gives the team a short path from image to service without running a cluster.

Advantages:
- Managed scheduling
- Scales by request rate

Disadvantages:
- AWS-specific setup

Effort: Medium

Risk: Low

#### Kubernetes {#kubernetes}

Advantages:
- Portable workloads
- Flexible scaling

Disadvantages:
- Cluster maintenance

Effort: High

Risk: Medium

#### Single VM {#vm}

Advantages:
- Simple to debug
- Low starting cost

Disadvantages:
- Single point of failure

Effort: Low

Risk: High

:::

:::decision id=database-engine item=smoke
### Which database should store reservations?

A room can only be booked once per night. The pilot starts in one region with a small catalog.

#### PostgreSQL {#postgres}

Recommended: true

Rationale: A unique constraint protects bookings across replicas, and SQL keeps occupancy reports simple.

Advantages:
- Strong transactions
- Flexible reporting

Disadvantages:
- Requires a database service

Effort: Medium

Risk: Low

#### SQLite {#sqlite}

Advantages:
- No separate service
- One file to back up

Disadvantages:
- Needs a single writer and durable storage

Effort: Low

Risk: Medium

#### DynamoDB {#dynamodb}

Advantages:
- Managed capacity
- Conditional writes

Disadvantages:
- Reports need extra indexes

Effort: High

Risk: Medium

:::

:::decision id=deployment-strategy item=rollback
### How should we release a new version?

We need to limit failed bookings while keeping the previous version available.

#### Rolling {#rolling}

Advantages:
- Reuses existing capacity

Disadvantages:
- Mixed versions during rollout

Effort: Low

Risk: Medium

#### Blue-green {#blue-green}

Recommended: true

Rationale: A traffic switch makes rollback fast enough for the pilot.

Advantages:
- Fast rollback
- Isolated preflight

Disadvantages:
- Temporary double capacity

Effort: Medium

Risk: Low

#### Canary {#canary}

Advantages:
- Limits initial exposure

Disadvantages:
- Needs reliable error metrics

Effort: High

Risk: Medium

:::

## Risks and dependencies {#risks}

For SQLite the storage adapter must run as a single writer with a persistent volume. Test that constraint before rehearsing traffic changes.

## Implementation {#implementation}

- [ ] Record the local image version and digest {#inventory}
- [ ] Describe the ECS service and health check {#ecs}
- [ ] Prepare the Kubernetes deployment and readiness probe {#kubernetes}
- [ ] Prepare a VM service unit with restart limits {#vm}
- [ ] Define a PostgreSQL uniqueness constraint {#postgres}
- [ ] Configure a persistent SQLite file and single writer {#sqlite}
- [ ] Define the DynamoDB conditional write {#dynamodb}
- [ ] Model a rolling replacement {#rolling}
- [ ] Model a blue-green traffic switch {#blue-green}
- [ ] Define a canary error threshold {#canary}

## Apply and verify {#apply}

- [ ] Test a duplicate booking and restart on the chosen stack {#smoke}
- [ ] Rehearse the chosen rollback and verify the reservation {#rollback}

## Results and evidence {#results}

No deployment has occurred. Attach local observations to each manual validation.

## Handoff and ownership {#handoff}

The agent can inventory the image immediately. The reviewer selects options above. Resume eligible tasks and check the combined outputs before handoff.

## Timeline {#timeline}

The initial proposal uses a simulated pilot. Record actual rehearsal dates when the checks run.
