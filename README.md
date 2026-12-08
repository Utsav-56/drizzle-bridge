A custom bridge adapter for drizzle

## Why need it ?

In the development time our team does not have all necessary powerful resources to spin the actual postgres server. and due to this they are not able to test the database and backend

so for this we made a bridge just that they can use and test them

## Why not use pglite then ?

Pglite is a great thing to spin low overhead postgres server but we often came across the issue that if the backend is spinned up, drizzle studio or other SQL viewer tools were not able to open it due to single lock policy, this also caused some issues in Developer experience.

## Is this self made ?

Not at all, i am not ashamed to tell that the bridge is made by help of Ai, and mostly `Gemini` models,

We tested it in a real project and we were able to get the needs we were trying to achieve
it may not be sufficient for all use cases but it works for us and will look further in future if any new needs is required

## Usage in project

run:

```bash
bun add github:Utsav-56/drizzle-bridge
```
