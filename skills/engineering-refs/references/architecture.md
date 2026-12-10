# Architecture

This file helps with decisions about where code lives and which parts may depend on which. Each entry is an open source read and checked on 2026-12-10.

## Hexagonal: ports and adapters (Cockburn)

- **Source**: Alistair Cockburn, [Hexagonal architecture](https://alistair.cockburn.us/hexagonal-architecture/), checked on 2026-12-10. The page blocks automated reading; the text of the original article came through search and was read there.
- **What it teaches**: the application talks to the world through ports, each one a subject with a purpose. For each technology there is an adapter that converts. This way the same core can be driven by a user, a test or a batch, and run against a real or a fake database. The rule is not to let what is inside leak out, or the reverse.
- **When to use**: in a codebase with ports and adapters, every vendor dependency. The port describes the fact in your own model, not what the vendor delivers.
- **When not to use**: do not create a port for something with no second adapter and no boundary with the outside world. The article says the number of ports is a matter of taste and that a few are enough.

## Ubiquitous Language (Fowler on Evans)

- **Source**: Martin Fowler, [Ubiquitous Language](https://martinfowler.com/bliki/UbiquitousLanguage.html), on Eric Evans's term in _Domain-Driven Design_, checked on 2026-12-10.
- **What it teaches**: developers and the people who operate the business use the same language, based on the domain model and rigorous enough for software. It is tested by talking with the domain experts and it evolves with understanding.
- **When to use**: names of domain events, values of business enums and text the operation says out loud.
- **When not to use**: do not translate the operation's term just to "keep it in English"; that creates a second truth. Do not spread the operation's language into function or field names either.

## Bounded Context (Fowler on Evans)

- **Source**: Martin Fowler, [Bounded Context](https://martinfowler.com/bliki/BoundedContext.html), checked on 2026-12-10.
- **What it teaches**: a single model for the whole system does not hold up; the domain is divided into contexts, each with a consistent model, and the mapping between them is explicit. Words like "customer" and "product" change meaning from one context to another.
- **When to use**: when deciding whether something becomes another deployment or package, and when explaining why an order in the store, an order in the ERP and an order in your own system are not the same thing.
- **When not to use**: do not open a new context for folder organization. The boundary comes from a different language and a different model.

## Anticorruption Layer (Evans)

- **Source**: Eric Evans, interview in the DDD community notes, [chapter 14](https://www.dddcommunity.org/uncategorized/ch14/), and the pattern description on [Microsoft Learn](https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer), checked on 2026-12-10. The book chapter was not read.
- **What it teaches**: a translation layer that protects your model from a bad or incompatible external model. Evans separates the stance: a bridge when both sides cooperate, a wall when you are defending yourself. The layer belongs to one side only, built by whoever is protecting itself. If the external model is clean and the translation is simple, it may not even be an ACL.
- **When to use**: a vendor payload becoming a fact in your system. The translation lives in the adapter, not in the service.
- **When not to use**: a vendor with a clean model, close to yours: a simple adapter is enough, with no extra defensive layer.

## Gateway (Fowler, PoEAA)

- **Source**: Martin Fowler, [Gateway](https://martinfowler.com/eaaCatalog/gateway.html), checked on 2026-12-10.
- **What it teaches**: put all the special code for accessing an external resource in one class with a plain object interface. The rest of the system talks to it and does not need to know the resource's API, which also makes it easier to replace the resource later.
- **When to use**: every outbound call. This is what an adapter already is; the pattern name helps in review: if the vendor's API shows up outside the adapter, a gateway is missing.
- **When not to use**: do not stack a gateway on top of a gateway. An adapter plus a resilient HTTP client are already the two layers.

## Service Layer (Fowler, PoEAA)

- **Source**: Randy Stafford at Martin Fowler's site, [Service Layer](https://martinfowler.com/eaaCatalog/serviceLayer.html), checked on 2026-12-10.
- **What it teaches**: define the application boundary with a set of operations and coordinate the response of each one, instead of repeating the interaction in every interface (screen, API, integration). This avoids duplication across different interfaces.
- **When to use**: a business action called from more than one entry point, such as a dashboard, a customer portal, a tool server or a cron job.
- **When not to use**: do not put pure business rules in the service layer; they belong in a shared rules module as pure, testable functions.

## Transaction Script and Anemic Domain Model (Fowler)

- **Source**: Martin Fowler, [Transaction Script](https://martinfowler.com/eaaCatalog/transactionScript.html) and [Anemic Domain Model](https://martinfowler.com/bliki/AnemicDomainModel.html), checked on 2026-12-10.
- **What it teaches**: Transaction Script organizes logic as one procedure per request, talking directly to the database. Fowler criticizes the anemic model: objects with only data and services with all the logic cost the same as a domain model without giving its benefit; in the end they become Transaction Scripts.
- **When to use**: workflow steps and cron jobs are Transaction Scripts, and for that kind of flow this is appropriate. The care is to keep the decision rule outside the script.
- **When not to use**: do not introduce rich classes only because of the article. Where the codebase uses plain interfaces for entities, its alternative to anemia is a pure function in a shared rules module.

## Unit of Work (Fowler, PoEAA)

- **Source**: Martin Fowler, [Unit of Work](https://martinfowler.com/eaaCatalog/unitOfWork.html), and, in the same series, [Repository](https://martinfowler.com/eaaCatalog/repository.html), checked on 2026-12-10.
- **What it teaches**: Unit of Work gathers everything a business transaction changes and writes it at once, avoiding many small database calls and a transaction left open for a long time. Repository gives a collection-like interface over persistence, useful when there are many domain classes and heavy queries.
- **When to use**: a write that touches several rows that must hold together. Use whatever your database client offers as one transaction (for example a batch call).
- **When not to use**: do not create a change-tracking object or a Repository layer over your query builder without a clear need.

## Not checked

No cited source was left unopened. The books by Evans (_Domain-Driven Design_) and Fowler (_Patterns of Enterprise Application Architecture_) were not read in full; only the pages cited above. Cockburn's article was read from the text returned by search, because his page blocks automated reading. The page `martinfowler.com/bliki/AnticorruptionLayer.html` does not exist (404) and is not cited.
