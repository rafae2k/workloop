# Code design

This file helps with decisions about how to shape new code: module boundaries, types at the edge, integrations with outside systems, variants of an algorithm and object construction. Each entry is an open source read and checked on 2026-12-10.

## Deep modules (Ousterhout)

- **Source**: John Ousterhout, _A Philosophy of Software Design_, [book page](https://web.stanford.edu/~ouster/cgi-bin/book.php) and [Google talk](https://www.youtube.com/watch?v=bmSAYlu0NcY), checked on 2026-12-10.
- **What it teaches**: the cost of a module is its interface (signatures, side effects, call order); the benefit is what it hides. A good module has a small interface and a lot of work behind it. In the talk he says method size is not the problem, depth is.
- **When to use**: when creating a shared helper (platform limit, external call, date). Ask whether the caller needs to know something the module could hide. Also when deciding how to split a large file: split by responsibility, not by line count.
- **When not to use**: do not wrap a one-line call in a function just to have a layer. An interface that repeats the implementation hides nothing.

## Parse, don't validate (Alexis King)

- **Source**: Alexis King, [Parse, don't validate](https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/), checked on 2026-12-10.
- **What it teaches**: validating and then discarding the information forces the code that follows to check again. Parsing returns a stronger type that carries the guarantee, and the check happens once, at the edge. Checks scattered through the processing are the "shotgun parsing" the text condemns.
- **When to use**: every fact that comes in from a webhook or goes out to a vendor (date, amount in cents, address, id). The edge parses into a shared type; the rest of the code receives the type, not the string.
- **When not to use**: a value used in one place, inside the same function. Do not create a branded type for every field.

## Adapter (refactoring.guru)

- **Source**: refactoring.guru, [Adapter](https://refactoring.guru/design-patterns/adapter), checked on 2026-12-10.
- **What it teaches**: an object converts the interface of a component (third-party or legacy) into the one your code expects, and the wrapped component does not know the adapter exists. Business code talks only to the interface you defined.
- **When to use**: every integration with a vendor (ERP, store, payment gateway, carrier, CRM). In a codebase with ports and adapters, the port describes the fact in your own model and the adapter translates the vendor's format.
- **When not to use**: do not create an adapter between two of your own modules. If both sides are yours, change the interface.

## Strategy (refactoring.guru)

- **Source**: refactoring.guru, [Strategy](https://refactoring.guru/design-patterns/strategy), checked on 2026-12-10.
- **What it teaches**: take each variant of an algorithm out of the large class and give all of them the same interface; the caller receives the ready variant and does not choose. The large class stops growing with every new variant.
- **When to use**: when a `switch` or an `if` chain by type grows with every new case and each branch has its own logic (node types in an automation graph, carriers, channels).
- **When not to use**: two stable variants. A `Record<type, function>` or an `if` is enough and needs no interface. Where the codebase avoids classes for entities, a strategy is a small interface, not a hierarchy.

## Factory Method (refactoring.guru)

- **Source**: refactoring.guru, [Factory Method](https://refactoring.guru/design-patterns/factory-method), checked on 2026-12-10.
- **What it teaches**: replace scattered `new` calls with a call to a factory method, so client code depends on the product interface and not on the concrete class. The book version uses creator subclasses.
- **When to use**: where the same adapter is built with the same secrets in several places. In TypeScript a function or a `static` that reads the environment and returns the object is enough; no creator hierarchy is needed.
- **When not to use**: do not create a `Creator` and a `Product` for a single constructor. In tests, calling `new` directly with fake values is fine.

## Not checked

No cited source was left unopened: all were opened on 2026-12-10. Ousterhout's book was not read in full; the claims come from the author's page and his talk.
