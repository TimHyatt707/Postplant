// "Hide CS2 while recording": a small Windows helper that keeps CS2's window off-screen and out of
// the way of focus, and mutes CS2 in the Windows volume mixer. HLAE records the game's own mix, so
// clips keep their sound. Before CS2 quits the recorder tells it so ("quitting"): it unmutes CS2
// then (Windows remembers an app's mute) but keeps it hidden and out of focus until it has closed.
// When told to stop (its stdin closes, also if the service dies) it puts everything back.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DATA } from "./config.ts";

const SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Democlip {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}

  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
  }
  [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    int GetCount(out int count);
    int Item(int index, out IMMDevice device);
  }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }
  [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionManager2 {
    int GetAudioSessionControl(IntPtr a, int b, out IntPtr c);
    int GetSimpleAudioVolume(IntPtr a, int b, out IntPtr c);
    int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
  }
  [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionEnumerator {
    int GetCount(out int count);
    int GetSession(int index, out IAudioSessionControl2 session);
  }
  [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioSessionControl2 {
    int GetState(out int state);
    int GetDisplayName(out IntPtr name);
    int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid ctx);
    int GetIconPath(out IntPtr path);
    int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid ctx);
    int GetGroupingParam(out Guid g);
    int SetGroupingParam(ref Guid g, ref Guid ctx);
    int RegisterAudioSessionNotification(IntPtr n);
    int UnregisterAudioSessionNotification(IntPtr n);
    int GetSessionIdentifier(out IntPtr id);
    int GetSessionInstanceIdentifier(out IntPtr id);
    int GetProcessId(out uint pid);
  }
  [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ISimpleAudioVolume {
    int SetMasterVolume(float level, ref Guid ctx);
    int GetMasterVolume(out float level);
    int SetMute(bool mute, ref Guid ctx);
    int GetMute(out bool mute);
  }

  public static class Hider {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

    const uint SWP_NOSIZE = 0x1, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10;
    const int GWL_EXSTYLE = -20;
    const long WS_EX_NOACTIVATE = 0x08000000;
    const int OFF = -32000;

    static readonly Dictionary<IntPtr, RECT> moved = new Dictionary<IntPtr, RECT>();
    static readonly Dictionary<IntPtr, long> styled = new Dictionary<IntPtr, long>();
    static readonly List<ISimpleAudioVolume> muted = new List<ISimpleAudioVolume>();
    static readonly HashSet<uint> mutedPids = new HashSet<uint>();

    static HashSet<uint> Cs2Pids() {
      var set = new HashSet<uint>();
      foreach (var p in Process.GetProcessesByName("cs2")) set.Add((uint)p.Id);
      return set;
    }

    static List<IntPtr> GameWindows(HashSet<uint> pids) {
      var list = new List<IntPtr>();
      EnumWindows((h, l) => {
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        if (!pids.Contains(pid) || !IsWindowVisible(h)) return true;
        var sb = new StringBuilder(64);
        GetClassName(h, sb, 64);
        if (sb.ToString() == "SDL_app") list.Add(h);
        return true;
      }, IntPtr.Zero);
      return list;
    }

    static void HideWindows(HashSet<uint> pids) {
      foreach (var h in GameWindows(pids)) {
        RECT r;
        if (!GetWindowRect(h, out r)) continue;
        if (!styled.ContainsKey(h)) {
          long ex = GetWindowLongPtr(h, GWL_EXSTYLE).ToInt64();
          styled[h] = ex;
          SetWindowLongPtr(h, GWL_EXSTYLE, new IntPtr(ex | WS_EX_NOACTIVATE));
        }
        if (r.Left != OFF || r.Top != OFF) {
          if (!moved.ContainsKey(h) && r.Left > -30000) moved[h] = r;
          SetWindowPos(h, IntPtr.Zero, OFF, OFF, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
      }
    }

    static void ForEachSession(Action<uint, ISimpleAudioVolume> f) {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
      IMMDeviceCollection devices;
      if (en.EnumAudioEndpoints(0, 1, out devices) != 0) return;
      int n;
      devices.GetCount(out n);
      Guid iid = typeof(IAudioSessionManager2).GUID;
      for (int i = 0; i < n; i++) {
        IMMDevice dev;
        if (devices.Item(i, out dev) != 0) continue;
        object o;
        if (dev.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) continue;
        IAudioSessionEnumerator sessions;
        if (((IAudioSessionManager2)o).GetSessionEnumerator(out sessions) != 0) continue;
        int count;
        sessions.GetCount(out count);
        for (int j = 0; j < count; j++) {
          IAudioSessionControl2 s;
          if (sessions.GetSession(j, out s) != 0) continue;
          uint pid;
          s.GetProcessId(out pid);
          f(pid, (ISimpleAudioVolume)s);
        }
      }
    }

    static void MuteSessions(HashSet<uint> pids) {
      Guid ctx = Guid.Empty;
      ForEachSession((pid, v) => {
        if (!pids.Contains(pid)) return;
        bool m;
        v.GetMute(out m);
        // A session the player muted themselves stays theirs: only ours get unmuted later.
        if (m) return;
        v.SetMute(true, ref ctx);
        muted.Add(v);
        mutedPids.Add(pid);
      });
    }

    static void GiveFocusBack(HashSet<uint> pids, IntPtr previous) {
      IntPtr fg = GetForegroundWindow();
      uint fgPid;
      uint fgThread = GetWindowThreadProcessId(fg, out fgPid);
      if (!pids.Contains(fgPid) || previous == IntPtr.Zero || !IsWindow(previous)) return;
      uint me = GetCurrentThreadId();
      AttachThreadInput(me, fgThread, true);
      SetForegroundWindow(previous);
      AttachThreadInput(me, fgThread, false);
    }

    /** Set when CS2 is about to quit: unmute now, but keep it hidden and out of focus until it's gone. */
    static volatile bool quitting = false;

    static void Unmute() {
      Guid ctx = Guid.Empty;
      foreach (var v in muted) { try { v.SetMute(false, ref ctx); } catch {} }
      muted.Clear();
    }

    static void Restore() {
      Unmute();
      foreach (var kv in styled) { try { SetWindowLongPtr(kv.Key, GWL_EXSTYLE, new IntPtr(kv.Value)); } catch {} }
      foreach (var kv in moved) { try { SetWindowPos(kv.Key, IntPtr.Zero, kv.Value.Left, kv.Value.Top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE); } catch {} }
    }

    public static void Run() {
      IntPtr previous = GetForegroundWindow();
      var started = DateTime.UtcNow;
      bool stop = false;
      var reader = new Thread(() => {
        try { string line; while ((line = Console.In.ReadLine()) != null) if (line == "quitting") quitting = true; } catch {}
        stop = true;
      });
      reader.IsBackground = true;
      reader.Start();
      Console.WriteLine("ready");
      bool unmuted = false;
      while (!stop) {
        try {
          if (quitting && !unmuted) {
            // Windows remembers an app's mute, so it has to be undone while CS2 still runs.
            Unmute();
            unmuted = true;
            Console.WriteLine("unmuted");
          }
          var pids = Cs2Pids();
          if (pids.Count > 0) {
            HideWindows(pids);
            if (!quitting) MuteSessions(pids);
            // CS2 takes focus while it starts and again while it closes; hand it back to what the player was using.
            if (quitting || (DateTime.UtcNow - started).TotalSeconds < 120) GiveFocusBack(pids, previous);
          }
        } catch (Exception e) { Console.WriteLine("error " + e.Message); }
        Thread.Sleep(250);
      }
      Restore();
      Console.WriteLine("restored");
    }
  }
}
`;

export interface GameHider {
  /** CS2 is about to quit: unmutes it now, but keeps it hidden and out of focus until stop(). */
  quitting(): Promise<void>;
  /** Unmutes CS2 and puts its window back; resolves once done (or after a few seconds). */
  stop(): Promise<void>;
}

/** Starts hiding CS2 (now or once it starts) until stop(). */
export async function hideGame(log: (s: string) => void): Promise<GameHider> {
  const dir = path.join(DATA, "helpers");
  fs.mkdirSync(dir, { recursive: true });
  const cs = path.join(dir, "hide-game.cs");
  fs.writeFileSync(cs, SOURCE);
  const command = `Add-Type -Path '${cs.replace(/'/g, "''")}'; [Democlip.Hider]::Run()`;
  const child: ChildProcess = spawn("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let out = "";
  child.stdout!.on("data", (d: Buffer) => {
    out += d.toString();
    for (const line of d.toString().split(/\r?\n/)) if (line.startsWith("error ")) log(`hide CS2: ${line.slice(6)}`);
  });
  child.stderr!.on("data", (d: Buffer) => log(`hide CS2: ${d.toString().trim().split(/\r?\n/)[0]}`));
  const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  // Compiling the helper takes a moment; start CS2 once it's watching so the window never shows.
  for (let i = 0; i < 60 && !out.includes("ready") && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 250));
  if (!out.includes("ready")) log("hide CS2: the helper didn't start; CS2 will show as usual");
  return {
    async quitting() {
      if (child.exitCode !== null) return;
      child.stdin!.write("quitting\n");
      for (let i = 0; i < 20 && !out.includes("unmuted") && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
    },
    async stop() {
      child.stdin!.end();
      await Promise.race([exited, new Promise((r) => setTimeout(r, 8000))]);
      if (child.exitCode === null) child.kill();
    },
  };
}
