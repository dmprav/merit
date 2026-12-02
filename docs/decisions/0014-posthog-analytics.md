# Collect analytics for a defined purpose

Accepted 14 November 2026. Revised 21 November 2026.

Use [PostHog](https://posthog.com/) to understand how people carry out grant work
and where the product falls short. Let the question determine what to collect.
Record actions and outcomes by default. Keep product event collection behind the [analytics foundation](../../foundation/analytics/README.md).
Opt-in server and worker traces use the [telemetry foundation](0012-opentelemetry-checkly.md)
and regional OTLP endpoints. Provider-attempt metadata explains latency, token
use and rejected output without sampling grant material.

Merit first chose PostHog to evaluate how visitors used the public site, guides,
and demo. It could record those events without tracking cookies or building
person profiles. The trial therefore gave up cross-visit attribution. Isolating
the SDK in one adapter let features report events through a vendor-neutral contract. [Original analytics decision](https://github.com/dmprav/merit/pull/109)

Link a person's activity across visits only when the question depends on knowing
they returned. Sample workspace content only when answering the question requires
reading the work itself. Grant material and judgments can remain confidential
even after names are removed. Before collecting a sample, establish what the
organization permits, who needs to read it, and when to delete it. Revisit those
limits before using it for another purpose.
