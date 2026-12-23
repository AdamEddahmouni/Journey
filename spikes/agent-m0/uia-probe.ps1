Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$wins = $root.FindAll(
  [System.Windows.Automation.TreeScope]::Children,
  [System.Windows.Automation.Condition]::TrueCondition
)
foreach ($win in $wins) {
  $name = $win.Current.Name
  if (-not $name) { continue }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $elements = $win.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  $sw.Stop()
  [pscustomobject]@{ app = $name; elements = $elements.Count; ms = $sw.ElapsedMilliseconds }
}
