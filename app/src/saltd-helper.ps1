# Assistant Windows du démon des SALT (lancé et piloté par src/saltd.js, jamais à la main).
# Un petit hôte C# invisible : raccourcis clavier globaux (RegisterHotKey), capture du texte sélectionné (Ctrl+C simulé,
# presse-papier restauré ensuite), écriture / collage du résultat, notification (bulle de la zone de notification).
# Protocole ligne à ligne : commandes sur l'entrée standard, événements sur la sortie. Les textes passent en base64 (UTF-8).
#   REG <id> <combo>        -> OK REG <id> | ERR REG <id> <message>     (combo : Ctrl+Maj+Espace, Alt+F1, 1, F2…)
#   UNREG <id> | UNREGALL
#   CAPTURE <req>           -> CAP <req> <b64>          (texte sélectionné dans l'appli au premier plan, vide si rien)
#   GETCLIP <req>           -> CLIPTXT <req> <b64>      (texte du presse-papier)
#   CLIP <req> <b64>        -> DONE <req>               (copie dans le presse-papier)
#   PASTE <req> <b64>       -> DONE <req>               (remplace la sélection : copie puis Ctrl+V, presse-papier restauré)
#   NOTIFY <b64titre> <b64texte>
#   événement : HOT <id>
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class SaltHost : Form {
  [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  const int WM_HOTKEY = 0x0312; const uint KEYUP = 0x0002;
  Dictionary<int, string> ids = new Dictionary<int, string>(); Dictionary<string, int> byName = new Dictionary<string, int>(); int next = 1;
  NotifyIcon tray;
  public SaltHost() {
    ShowInTaskbar = false; FormBorderStyle = FormBorderStyle.None; Opacity = 0; Width = 1; Height = 1;
    tray = new NotifyIcon(); tray.Icon = System.Drawing.SystemIcons.Information; tray.Text = "PAIZ · SALT"; tray.Visible = true;
  }
  protected override void SetVisibleCore(bool v) { base.SetVisibleCore(false); }
  static void Out(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }
  static string B64(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s ?? "")); }
  static string Un(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s ?? "")); }
  static bool Parse(string combo, out uint mods, out uint vk) {
    mods = 0; vk = 0;
    foreach (var raw in combo.Split('+')) {
      var p = raw.Trim(); var l = p.ToLowerInvariant(); if (l.Length == 0) continue;
      if (l == "ctrl" || l == "control") { mods |= 2; continue; }
      if (l == "alt") { mods |= 1; continue; }
      if (l == "maj" || l == "shift") { mods |= 4; continue; }
      if (l == "win") { mods |= 8; continue; }
      if (l == "espace" || l == "space") { vk = (uint)Keys.Space; continue; }
      if (l.Length == 1 && char.IsDigit(l[0])) { vk = (uint)(Keys.D0 + (l[0] - '0')); continue; }
      if (l.Length == 1 && char.IsLetter(l[0])) { vk = (uint)char.ToUpperInvariant(l[0]); continue; }
      if (l == "²") { vk = 0xDE; continue; }
      Keys k; if (Enum.TryParse<Keys>(p, true, out k)) { vk = (uint)k; continue; }
      return false;
    }
    return vk != 0;
  }
  void Reg(string name, string combo) {
    Unreg(name); uint m, v;
    if (!Parse(combo, out m, out v)) { Out("ERR REG " + name + " " + B64("Touche inconnue : " + combo)); return; }
    int id = next++;
    if (!RegisterHotKey(Handle, id, m | 0x4000, v)) { Out("ERR REG " + name + " " + B64("Raccourci déjà pris par une autre appli : " + combo)); return; }
    ids[id] = name; byName[name] = id; Out("OK REG " + name);
  }
  void Unreg(string name) { int id; if (byName.TryGetValue(name, out id)) { UnregisterHotKey(Handle, id); ids.Remove(id); byName.Remove(name); } }
  void UnregAll() { foreach (var id in new List<int>(ids.Keys)) UnregisterHotKey(Handle, id); ids.Clear(); byName.Clear(); }
  protected override void WndProc(ref Message m) {
    if (m.Msg == WM_HOTKEY) { string n; if (ids.TryGetValue(m.WParam.ToInt32(), out n)) Out("HOT " + n); }
    base.WndProc(ref m);
  }
  // relâche les touches de modification encore tenues (sinon Ctrl+C devient Ctrl+Maj+C…)
  static void ReleaseMods() { foreach (byte k in new byte[] { 0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5 }) keybd_event(k, 0, KEYUP, UIntPtr.Zero); }
  static void Chord(byte key) { keybd_event(0x11, 0, 0, UIntPtr.Zero); keybd_event(key, 0, 0, UIntPtr.Zero); keybd_event(key, 0, KEYUP, UIntPtr.Zero); keybd_event(0x11, 0, KEYUP, UIntPtr.Zero); }
  IDataObject Save() { try { return Clipboard.GetDataObject(); } catch { return null; } }
  void Restore(IDataObject d) { try { if (d != null) Clipboard.SetDataObject(d, true); } catch { } }
  string GrabSelection() {
    var saved = Save(); string text = "";
    try { Clipboard.Clear(); } catch { }
    Thread.Sleep(60); ReleaseMods(); Thread.Sleep(40); Chord(0x43); // Ctrl+C
    for (int i = 0; i < 25; i++) { Thread.Sleep(20); Application.DoEvents(); try { if (Clipboard.ContainsText()) { text = Clipboard.GetText(); break; } } catch { } }
    Restore(saved); return text;
  }
  void SetClip(string t) { for (int i = 0; i < 5; i++) { try { Clipboard.SetText(string.IsNullOrEmpty(t) ? " " : t); return; } catch { Thread.Sleep(30); } } }
  void Paste(string t) { var saved = Save(); SetClip(t); Thread.Sleep(40); ReleaseMods(); Chord(0x56); Thread.Sleep(250); Restore(saved); }
  public void Run(string line) {
    var a = line.Split(new[] { ' ' }, 3); var cmd = a[0];
    try {
      if (cmd == "REG" && a.Length == 3) Reg(a[1], a[2]);
      else if (cmd == "UNREG" && a.Length >= 2) Unreg(a[1]);
      else if (cmd == "UNREGALL") UnregAll();
      else if (cmd == "CAPTURE" && a.Length >= 2) Out("CAP " + a[1] + " " + B64(GrabSelection()));
      else if (cmd == "GETCLIP" && a.Length >= 2) { string t = ""; try { if (Clipboard.ContainsText()) t = Clipboard.GetText(); } catch { } Out("CLIPTXT " + a[1] + " " + B64(t)); }
      else if (cmd == "CLIP" && a.Length == 3) { SetClip(Un(a[2])); Out("DONE " + a[1]); }
      else if (cmd == "PASTE" && a.Length == 3) { Paste(Un(a[2])); Out("DONE " + a[1]); }
      else if (cmd == "NOTIFY" && a.Length == 3) { var t = Un(a[2]); tray.ShowBalloonTip(6000, Un(a[1]), t.Length > 240 ? t.Substring(0, 240) + "…" : t, ToolTipIcon.None); }
      else if (cmd == "QUIT") { tray.Visible = false; Application.Exit(); }
    } catch (Exception e) { Out("ERR " + cmd + " " + B64(e.Message)); }
  }
  protected override void OnFormClosed(FormClosedEventArgs e) { tray.Visible = false; base.OnFormClosed(e); }
  public static void Main2() {
    Console.InputEncoding = Encoding.UTF8; Console.OutputEncoding = Encoding.UTF8;
    var host = new SaltHost(); var h = host.Handle; // crée la fenêtre (et son fil de messages) avant de lire les commandes
    var reader = new Thread(() => {
      string line; while ((line = Console.In.ReadLine()) != null) { var l = line; host.BeginInvoke((Action)(() => host.Run(l))); }
      host.BeginInvoke((Action)(() => { host.tray.Visible = false; Application.Exit(); })); // PAIZ parti : on s'en va aussi
    });
    reader.IsBackground = true; reader.Start();
    Out("READY");
    Application.Run(host);
  }
}
'@
[SaltHost]::Main2()
