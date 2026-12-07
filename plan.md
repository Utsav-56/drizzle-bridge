Make the cli logic changed entirely,

the new logic now is,

1. we dump our code in the ./orm folder,
2. we read the tsconfig json and if the path of "@orm/*" is not set then we set it

## How to export codes ?

We take the dialect as the config base, if the dialect of "sqlite" is passed then in the orm folder we will set the code for sqlite,

if the dialect is "pg" then we set the code for pg, from pg.ts file of each item

## Folder structure we expect

1. @orm/core.ts, here the code of the [dialect].ts is stored, for e.g either sqlite or pg,

2. @orm/db will be a folder because we need to put 2 files there, base.ts and index.ts

## Important note

The migrations folder is not seperate now, we make the code of
