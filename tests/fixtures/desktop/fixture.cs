using System;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public class JourneyFixtureForm : Form
{
    private readonly string statePath;
    private readonly string layoutPath;
    private readonly TextBox nameField = new TextBox();
    private readonly Button applyButton = new Button();
    private readonly Button incrementButton = new Button();
    private readonly Button deleteButton = new Button();
    private readonly Button resetButton = new Button();
    private readonly Button delayedButton = new Button();
    private readonly Label statusLabel = new Label();
    private readonly ListBox itemsList = new ListBox();
    private readonly Panel dragSource = new Panel();
    private readonly Panel dropTarget = new Panel();
    private readonly Timer delayedTimer = new Timer();

    private string status = "Idle";
    private string appliedName = "";
    private int counter = 0;
    private string selectedItem = "";
    private string doubleClickedItem = "";
    private bool dropped = false;
    private bool finished = false;
    private bool deleted = false;
    private bool dragging = false;

    public JourneyFixtureForm(string statePath, string layoutPath)
    {
        this.statePath = statePath;
        this.layoutPath = layoutPath;

        Text = "Journey M1 Fixture";
        StartPosition = FormStartPosition.Manual;
        Location = new Point(60, 40);
        ClientSize = new Size(880, 560);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        MinimizeBox = true;
        Font = new Font("Segoe UI", 10f);

        var heading = new Label();
        heading.Text = "Journey M1 desktop qualification fixture";
        heading.AccessibleRole = AccessibleRole.StaticText;
        heading.AutoSize = true;
        heading.Location = new Point(16, 12);

        var nameLabel = new Label();
        nameLabel.Text = "Name";
        nameLabel.AccessibleRole = AccessibleRole.StaticText;
        nameLabel.AutoSize = true;
        nameLabel.Location = new Point(16, 48);

        nameField.Location = new Point(100, 44);
        nameField.Size = new Size(220, 28);
        nameField.AccessibleName = "Name field";
        nameField.AccessibleRole = AccessibleRole.Text;
        nameField.KeyDown += delegate(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Enter)
            {
                e.SuppressKeyPress = true;
                deleteButton.PerformClick();
            }
        };

        ConfigureButton(applyButton, "Apply name", new Point(340, 42), new Size(110, 32));
        ConfigureButton(incrementButton, "Increment counter", new Point(460, 42), new Size(150, 32));
        ConfigureButton(deleteButton, "Delete record", new Point(620, 42), new Size(120, 32));
        ConfigureButton(resetButton, "Reset", new Point(750, 42), new Size(100, 32));

        statusLabel.Location = new Point(16, 88);
        statusLabel.Size = new Size(840, 28);
        statusLabel.Text = status;
        statusLabel.AutoEllipsis = true;
        statusLabel.AccessibleRole = AccessibleRole.StaticText;

        var itemsLabel = new Label();
        itemsLabel.Text = "Items list";
        itemsLabel.AccessibleRole = AccessibleRole.StaticText;
        itemsLabel.AutoSize = true;
        itemsLabel.Location = new Point(16, 124);

        itemsList.Location = new Point(16, 148);
        itemsList.Size = new Size(300, 190);
        itemsList.IntegralHeight = false;
        itemsList.AccessibleName = "Items";
        itemsList.AccessibleRole = AccessibleRole.List;
        for (int i = 1; i <= 30; i++)
        {
            itemsList.Items.Add("Item " + i.ToString("00", CultureInfo.InvariantCulture));
        }
        itemsList.SelectedIndexChanged += delegate(object sender, EventArgs e)
        {
            if (itemsList.SelectedItem != null)
            {
                selectedItem = itemsList.SelectedItem.ToString();
                SetStatus("Selected: " + selectedItem);
            }
        };
        itemsList.DoubleClick += delegate(object sender, EventArgs e)
        {
            int index = itemsList.IndexFromPoint(itemsList.PointToClient(Cursor.Position));
            if (index < 0) index = itemsList.SelectedIndex;
            if (index >= 0)
            {
                doubleClickedItem = itemsList.Items[index].ToString();
                SetStatus("Double-clicked: " + doubleClickedItem);
            }
        };

        dragSource.Location = new Point(380, 160);
        dragSource.Size = new Size(120, 80);
        dragSource.BackColor = Color.LightSteelBlue;
        dragSource.AccessibleName = "Drag source";
        dragSource.AccessibleRole = AccessibleRole.Grouping;
        var dragSourceText = new Label();
        dragSourceText.Text = "Drag source";
        dragSourceText.AccessibleRole = AccessibleRole.StaticText;
        dragSourceText.AutoSize = true;
        dragSourceText.Location = new Point(20, 28);
        dragSource.Controls.Add(dragSourceText);
        MouseEventHandler beginDrag = delegate(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                dragging = true;
                dragSource.Capture = true;
            }
        };
        dragSource.MouseDown += beginDrag;
        dragSourceText.MouseDown += beginDrag;
        dragSource.MouseUp += delegate(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left) FinishDrag();
        };

        dropTarget.Location = new Point(620, 160);
        dropTarget.Size = new Size(120, 80);
        dropTarget.BackColor = Color.LightGreen;
        dropTarget.AccessibleName = "Drop target";
        dropTarget.AccessibleRole = AccessibleRole.Grouping;
        var dropTargetText = new Label();
        dropTargetText.Text = "Drop target";
        dropTargetText.AccessibleRole = AccessibleRole.StaticText;
        dropTargetText.AutoSize = true;
        dropTargetText.Location = new Point(24, 28);
        dropTarget.Controls.Add(dropTargetText);
        MouseEventHandler endDrag = delegate(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left) FinishDrag();
        };
        dropTarget.MouseUp += endDrag;
        dropTargetText.MouseUp += endDrag;

        ConfigureButton(delayedButton, "Run delayed status", new Point(380, 280), new Size(190, 32));

        delayedTimer.Interval = 700;
        delayedTimer.Tick += delegate(object sender, EventArgs e)
        {
            delayedTimer.Stop();
            finished = true;
            SetStatus("Finished");
        };

        applyButton.Click += delegate(object sender, EventArgs e)
        {
            appliedName = nameField.Text;
            SetStatus("Name applied: " + appliedName);
        };
        incrementButton.Click += delegate(object sender, EventArgs e)
        {
            counter++;
            SetStatus("Counter: " + counter.ToString(CultureInfo.InvariantCulture));
        };
        deleteButton.Click += delegate(object sender, EventArgs e)
        {
            deleted = true;
            SetStatus("Deleted");
        };
        resetButton.Click += delegate(object sender, EventArgs e)
        {
            nameField.Text = "";
            appliedName = "";
            counter = 0;
            selectedItem = "";
            doubleClickedItem = "";
            dropped = false;
            finished = false;
            deleted = false;
            delayedTimer.Stop();
            status = "Idle";
            statusLabel.Text = status;
            WriteState();
        };
        delayedButton.Click += delegate(object sender, EventArgs e)
        {
            finished = false;
            SetStatus("Working");
            delayedTimer.Stop();
            delayedTimer.Start();
        };

        AcceptButton = deleteButton;

        Controls.Add(heading);
        Controls.Add(nameLabel);
        Controls.Add(nameField);
        Controls.Add(applyButton);
        Controls.Add(incrementButton);
        Controls.Add(deleteButton);
        Controls.Add(resetButton);
        Controls.Add(statusLabel);
        Controls.Add(itemsLabel);
        Controls.Add(itemsList);
        Controls.Add(dragSource);
        Controls.Add(dropTarget);
        Controls.Add(delayedButton);
    }

    private static void ConfigureButton(Button button, string text, Point location, Size size)
    {
        button.Text = text;
        button.AccessibleName = text;
        button.AccessibleRole = AccessibleRole.PushButton;
        button.Location = location;
        button.Size = size;
        button.UseVisualStyleBackColor = true;
    }

    private void SetStatus(string value)
    {
        status = value;
        statusLabel.Text = value;
        WriteState();
    }

    private void FinishDrag()
    {
        if (!dragging) return;
        dragging = false;
        dragSource.Capture = false;
        Rectangle targetBounds = dropTarget.RectangleToScreen(dropTarget.ClientRectangle);
        if (targetBounds.Contains(Cursor.Position))
        {
            dropped = true;
            SetStatus("Dropped");
        }
        else
        {
            SetStatus("Drop missed");
        }
    }

    private static string JsonString(string value)
    {
        if (value == null) value = "";
        var builder = new StringBuilder();
        builder.Append('"');
        foreach (char ch in value)
        {
            switch (ch)
            {
                case '"': builder.Append("\\\""); break;
                case '\\': builder.Append("\\\\"); break;
                case '\b': builder.Append("\\b"); break;
                case '\f': builder.Append("\\f"); break;
                case '\n': builder.Append("\\n"); break;
                case '\r': builder.Append("\\r"); break;
                case '\t': builder.Append("\\t"); break;
                default:
                    if (ch < 32) builder.Append("\\u" + ((int)ch).ToString("x4", CultureInfo.InvariantCulture));
                    else builder.Append(ch);
                    break;
            }
        }
        builder.Append('"');
        return builder.ToString();
    }

    private void WriteState()
    {
        try
        {
            string json =
                "{\n" +
                "  \"name\": " + JsonString(nameField.Text) + ",\n" +
                "  \"appliedName\": " + JsonString(appliedName) + ",\n" +
                "  \"counter\": " + counter.ToString(CultureInfo.InvariantCulture) + ",\n" +
                "  \"selectedItem\": " + JsonString(selectedItem) + ",\n" +
                "  \"doubleClickedItem\": " + JsonString(doubleClickedItem) + ",\n" +
                "  \"dropped\": " + (dropped ? "true" : "false") + ",\n" +
                "  \"status\": " + JsonString(status) + ",\n" +
                "  \"finished\": " + (finished ? "true" : "false") + ",\n" +
                "  \"deleted\": " + (deleted ? "true" : "false") + "\n" +
                "}\n";
            File.WriteAllText(statePath, json, new UTF8Encoding(false));
        }
        catch (IOException)
        {
        }
    }

    private static string BoxJson(Control control)
    {
        Rectangle bounds = control.RectangleToScreen(control.ClientRectangle);
        return "{\"x\":" + bounds.X.ToString(CultureInfo.InvariantCulture) +
            ",\"y\":" + bounds.Y.ToString(CultureInfo.InvariantCulture) +
            ",\"width\":" + bounds.Width.ToString(CultureInfo.InvariantCulture) +
            ",\"height\":" + bounds.Height.ToString(CultureInfo.InvariantCulture) + "}";
    }

    private void WriteLayout()
    {
        try
        {
            Point origin = PointToScreen(Point.Empty);
            Rectangle window = Bounds;
            string json =
                "{\n" +
                "  \"window\": {\"x\":" + window.X.ToString(CultureInfo.InvariantCulture) +
                ",\"y\":" + window.Y.ToString(CultureInfo.InvariantCulture) +
                ",\"width\":" + window.Width.ToString(CultureInfo.InvariantCulture) +
                ",\"height\":" + window.Height.ToString(CultureInfo.InvariantCulture) + "},\n" +
                "  \"clientOrigin\": {\"x\":" + origin.X.ToString(CultureInfo.InvariantCulture) +
                ",\"y\":" + origin.Y.ToString(CultureInfo.InvariantCulture) + "},\n" +
                "  \"nameField\": " + BoxJson(nameField) + ",\n" +
                "  \"dragSource\": " + BoxJson(dragSource) + ",\n" +
                "  \"dropTarget\": " + BoxJson(dropTarget) + "\n" +
                "}\n";
            File.WriteAllText(layoutPath, json, new UTF8Encoding(false));
        }
        catch (IOException)
        {
        }
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        WriteLayout();
        WriteState();
        Activate();
    }

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [STAThread]
    public static void Main(string[] args)
    {
        // Per-monitor DPI aware: UIA bounds and pointer coordinates share the
        // physical pixel space with the agent helper, so a click on a reported
        // bounds center lands on that control at every display scale.
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        string statePath = Path.Combine(Path.GetTempPath(), "journey-fixture-state.json");
        string layoutPath = Path.Combine(Path.GetTempPath(), "journey-fixture-layout.json");
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--state") statePath = Path.GetFullPath(args[i + 1]);
            if (args[i] == "--layout") layoutPath = Path.GetFullPath(args[i + 1]);
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new JourneyFixtureForm(statePath, layoutPath));
    }
}
