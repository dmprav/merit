# Future design: committee preparation and publication

**Not implemented.** This design covers shared review discussion, committee briefs,
and publication. In the current workflow a manager [recommends funding](recommend-funding.md),
[records the committee’s decision](record-decisions.md), and can
[end the round](record-decisions.md#end-a-funding-round). Recording a decision
requires no published brief.

## Review discussion and committee readership

[Reviewer participation](participate-in-review.md) supports private drafts and
independent submissions today. Sharing other reviewers’ assessments for discussion
remains future work. Committee readers would receive explicit access to published
material, with the working area reserved for preparation.

## Prepare the committee brief

A committee brief would bring together application summaries, supporting sources,
submitted assessments, disagreements, open questions, and the manager’s
recommendations and reasons. It would show requested amounts, proposed allocations,
and the budget remaining or exceeded. A manager could explore recommendations above
budget and would need a viable revised plan for a reduced request.

AI could draft content and propose revisions. Each proposal would show the change,
its basis and its effects. The person’s existing writing would stay intact until
they accept the proposal. The [authority and commitment principles](../foundations/experience.md#make-authority-and-commitment-clear)
explain how acceptance differs from executing an authorized edit. The manager
would judge whether the brief was ready and could leave questions for the committee.

For the fictional Ride Together application, the brief might read:

> Sam recommends €28,000 subject to written transport confirmation. Jules
> recommends waiting for confirmation before committing. Dana supports reserving
> the funding because the applicant's survey shows a clear need. The committee
> needs to decide whether to commit now or defer until transport is confirmed.

The brief would link to the reviewers’ assessments and the evidence behind all
three positions.

## Publish a version for readers

The manager would review the brief, selected evidence and named readers before
publishing. Each publication would preserve a read-only version with the cited
documents, assessments, and criteria. Reviewer drafts and private notes would
stay in the working area.

Preparation could continue independently. Later publications would show the
changes and retain earlier versions. Reading any version would still require
current access.

Before implementing publication, define who must
approve, what the approval covers, and how it is established. The owning capability
must enforce those rules consistently across web and MCP, following the
[authority boundary](../foundations/architecture.md#authority-across-interfaces).
GitHub issues and milestones own delivery scope and sequencing.

[Current grantmaking workflows](review-and-decide.md)
