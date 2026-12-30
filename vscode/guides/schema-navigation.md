# Navigate a large schema

[Guide index](index.md) · [PostgreSQL migrations](postgres-workflow.md)

Search **Find a table or column…** to narrow both the explorer and diagram. Names are matched without case sensitivity. Press Escape in the search field to clear it. The count below the search reports matching objects, visible cards and the separate generation selection.

1. Search for a table name or a column such as `account_id`.
2. Select an explorer result to inspect it and move to its card.
3. Choose **Selected + relationships** in **Diagram scope** to show that object and its direct incoming/outgoing relationships. This mode follows selection and includes draft references. Cross-schema objects outside the current design are not drawn.
4. Use **Auto layout**, then **Fit diagram** to arrange a distant neighborhood and bring it into view. Auto layout updates only visible objects, places them clear of hidden objects and is saved as an undoable design edit. Search, focus and Fit do not change the saved schema or generation selection.
5. Choose **Search results** to return to all matching objects. Clear the search to show the full design.

![A focused relationship neighborhood in a live 181-table PostgreSQL schema](images/workflows/schema-navigation.png)

*The explorer shows one search result while the focused diagram also shows its referenced account table. The remaining 179 tables retain their layout.*

**Select matches** adds all matching imported objects to generation; it does not remove existing selections outside the search. **Clear selection** clears the entire generation selection. To generate only a subset, clear first, search, then select matches. Draft tables remain excluded. Selection changes persist with the design and support native Undo.

The existing limits remain: one schema per design, at most 200 objects and 10,000 columns/properties. Search reduces rendered cards and edges; it does not bypass catalog limits. Focused neighborhoods contain direct relationships only, not recursively expanded dependencies.
