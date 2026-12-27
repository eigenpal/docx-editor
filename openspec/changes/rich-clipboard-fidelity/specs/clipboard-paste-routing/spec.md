## ADDED Requirements

### Requirement: Paste selects the highest-fidelity flavour

Paste SHALL route flavours in fidelity order: an embedded internal fragment first, then external `text/html`, then `text/plain`. A fragment payload SHALL be decoded and read through the bounded OPC/XML reader under a dedicated decoded-size cap. A payload that fails decoding or reading, and a fragment that is refused at apply, SHALL degrade to the next flavour instead of failing the paste. Every paste SHALL commit as one transaction over the current selection. A paste-without-formatting action, bound to Cmd+Shift+V, SHALL force the `text/plain` lane.

A destination that prohibits an object SHALL report a reason and preserve the selection instead of silently losing the object.

#### Scenario: Internal fragment beats external HTML

- **WHEN** the pasted payload carries both a valid fragment attribute and visible HTML
- **THEN** the fragment lane inserts the full-fidelity blocks and the HTML projection is not used

#### Scenario: A refused fragment degrades instead of no-op

- **WHEN** the fragment decodes and reads but is refused at apply with a typed rejection
- **THEN** the paste proceeds through the external HTML projection, and through the plain lane if that also fails

#### Scenario: Paste without formatting forces plain text

- **WHEN** the user pastes with Cmd+Shift+V over a payload that carries HTML and a fragment
- **THEN** only the plain-text content is inserted, as if typed

#### Scenario: Suggesting mode preserves a chart

- **WHEN** a chart and text are pasted as a suggestion
- **THEN** the editor tracks the inserted fragment with its chart and formatting

#### Scenario: Headers, footers, and notes receive the rich payload

- **WHEN** a rich payload is pasted while the caret is in a header, footer, footnote, or endnote
- **THEN** the fragment lane inserts the blocks, without comments and note references

#### Scenario: An editable text box receives a picture with text

- **WHEN** the user pastes formatted text and a floating picture inside a text box
- **THEN** the text retains its formatting and the picture becomes inline

#### Scenario: A text box cannot contain another text box

- **WHEN** the user pastes a text box into an editable text box
- **THEN** the editor gives a reason and leaves the contents intact

#### Scenario: A foreign fragment cannot bring active content

- **WHEN** a pasted fragment does not match one of the page's last two copies
- **THEN** an embedded object becomes its preview picture, and no OLE storage, control, macro, or external picture enters the document

### Requirement: The command lane carries rich payloads and a plain twin

The `paste` editor command SHALL accept an optional HTML payload alongside the plain text and SHALL route it through the same flavour precedence as the event lane. A `pasteWithoutFormatting` command SHALL insert the plain text as if typed. The editor contract documentation and the public API snapshots SHALL be updated for both, and the adapters' clipboard reads SHALL fall back to plain text where rich reads are unavailable or stripped.

#### Scenario: Command paste with HTML uses the rich lane

- **WHEN** a host executes the paste command with plain text and an HTML payload carrying a fragment attribute
- **THEN** the fragment lane inserts the full-fidelity blocks

#### Scenario: pasteWithoutFormatting stays plain

- **WHEN** a host executes the pasteWithoutFormatting command while the clipboard HTML carries a fragment
- **THEN** only the plain text is inserted, as if typed
