## Adversarial pass

Your job in this pass is to find credible reasons why this change will fail in production. Assume it was written in a hurry by someone who tested only the happy path. Attack it:

- What happens if the process crashes, or a call fails, between two operations that must both happen?
- What happens if the same request, message or event is delivered twice, or a retry runs after a partial success?
- What happens if two users or workers perform this operation at the same moment?
- What happens while old and new versions of the application, or old stored data, coexist with the new code?
- What happens if the operation partially succeeds: which state is left behind, and who notices?
- Which assumptions does the code make but never enforce (ordering, uniqueness, non-null, units, ranges, time zones)?
- Can an alternative entry point, configuration or execution path bypass a condition the change relies on?
- Could the change, or the obvious fix for one of its problems, introduce a different regression?

Report only failures you can ground in the code with a concrete trigger. Unsupported "what if" speculation without a reachable path does not count.
