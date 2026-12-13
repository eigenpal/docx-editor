import { packagedFonts } from '@docx-editor.dev/fonts';
import { emojiFonts } from '@docx-editor.dev/fonts/emoji';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { definePopup, useDocxEditor, useFonts, useTableMenuSession } from '@docx-editor.dev/react';
import { createContext, useContext, useState, type ComponentProps } from 'react';
import {
  DocxEditor,
  DocxEditorPageSetupDialog,
  DocxEditorParagraphDialog,
  DocxEditorTextFormFieldDialog,
  DocxEditorHyperLink,
} from '@docx-editor.dev/react';
import type { DocxEditorPopups, DocxEditorTableMenuProps } from '@docx-editor.dev/react';
import '../../shared/dialog-customization.css';

function CustomHyperlink(props: ComponentProps<typeof DocxEditorHyperLink>) {
  return (
    <DocxEditorHyperLink {...props}>
      <DocxEditorHyperLink.Edit asChild>
        <button className="brand-dialog-button">Edit link</button>
      </DocxEditorHyperLink.Edit>
      <DocxEditorHyperLink.Apply asChild>
        <button className="brand-dialog-button">Save link</button>
      </DocxEditorHyperLink.Apply>
      <DocxEditorHyperLink.Copy hidden />
    </DocxEditorHyperLink>
  );
}

function CustomPageSetup(props: ComponentProps<typeof DocxEditorPageSetupDialog>) {
  return (
    <DocxEditorPageSetupDialog {...props}>
      <DocxEditorPageSetupDialog.Apply asChild>
        <button className="brand-dialog-button">Save settings</button>
      </DocxEditorPageSetupDialog.Apply>
    </DocxEditorPageSetupDialog>
  );
}

function CustomParagraph(props: ComponentProps<typeof DocxEditorParagraphDialog>) {
  return (
    <DocxEditorParagraphDialog {...props}>
      <DocxEditorParagraphDialog.Apply asChild>
        <button className="brand-dialog-button">Save settings</button>
      </DocxEditorParagraphDialog.Apply>
    </DocxEditorParagraphDialog>
  );
}

function CustomTextFormField(props: ComponentProps<typeof DocxEditorTextFormFieldDialog>) {
  return (
    <DocxEditorTextFormFieldDialog {...props}>
      <DocxEditorTextFormFieldDialog.Apply asChild>
        <button className="brand-dialog-button">Save settings</button>
      </DocxEditorTextFormFieldDialog.Apply>
    </DocxEditorTextFormFieldDialog>
  );
}

/** Shown on the row grip's menu only: the menu serves rows, columns, and tables. */
function HeaderRowToggle() {
  const session = useTableMenuSession();
  return session?.kind === 'row' ? <DocxEditor.TableMenu.RepeatHeaderRow /> : null;
}

/** Where an app action reports its result: a line under the demo heading. */
const StatusContext = createContext<(text: string) => void>(() => {});

/** An app action: reads the table size from the editor state. */
function TableSizeItem() {
  const editor = useDocxEditor();
  const report = useContext(StatusContext);
  return (
    <DocxEditor.TableMenu.Item
      label="Show table size"
      onSelect={() => {
        const table = editor?.snapshot().table;
        if (table) report(`The table has ${table.rows} rows and ${table.columns} columns.`);
      }}
    />
  );
}

/** The grip menus without delete rows, with a header-row toggle and an app action. */
function CustomTableMenu(props: DocxEditorTableMenuProps) {
  return (
    <DocxEditor.TableMenu {...props}>
      <DocxEditor.TableMenu.DeleteTableRow hidden />
      <DocxEditor.TableMenu.DeleteTableColumn hidden />
      <HeaderRowToggle />
      <TableSizeItem />
    </DocxEditor.TableMenu>
  );
}

const popups: DocxEditorPopups = {
  tableMenu: definePopup(CustomTableMenu),
  hyperlink: definePopup(CustomHyperlink),
  pageSetup: definePopup(CustomPageSetup),
  paragraph: definePopup(CustomParagraph),
  textFormField: definePopup(CustomTextFormField),
};
/** Two independently themed editors using the same custom button. */
export function DialogCustomizationDemo() {
  const [status, setStatus] = useState('');
  // One font configuration serves both editors.
  const fonts = useFonts(packagedFonts(), googleFonts(), emojiFonts());
  return (
    <StatusContext.Provider value={setStatus}>
      <main className="dialog-demo">
        <h1>Customize popups</h1>
        <p>
          Open File → Page setup or Format → Paragraph. Insert a link to try custom link actions.
          Insert a table and press a row or column grip to see a custom table menu.
        </p>
        <p role="status">{status}</p>
        <div className="dialog-demo-editors">
          <DocxEditor document="blank" fonts={fonts} className="brand-indigo" popups={popups} />
          <DocxEditor document="blank" fonts={fonts} className="brand-green" popups={popups} />
        </div>
      </main>
    </StatusContext.Provider>
  );
}
