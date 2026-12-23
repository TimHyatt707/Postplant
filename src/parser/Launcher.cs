using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

internal static class Launcher
{
    // Restrict the worker to its own SID and the Windows registry reads Node needs at startup.
    private const string ContainerName = "Postplant.DemoParser";
    private const uint ParseTimeoutMs = 180000;

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 2 || (args[0] != "match" && args[0] != "header"))
                throw new ArgumentException("Expected a parser mode and a demo path.");

            // Windows can fail to set up one AppContainer in two processes at once, so launchers take turns
            // until their worker has started. The parsing itself runs side by side.
            using (var setup = new Mutex(false, @"Local\Postplant.DemoParser.Setup"))
            {
                try { if (!setup.WaitOne(7000)) throw new TimeoutException("Another demo parser is still starting."); }
                catch (AbandonedMutexException) { } // Its owner ended early; the turn is ours.
                bool held = true;
                Action started = () => { if (held) { held = false; setup.ReleaseMutex(); } };
                try { return Run(args[0], args[1], started); }
                finally { started(); }
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Windows parser sandbox: " + error.Message);
            return 1;
        }
    }

    private static int Run(string mode, string demoPath, Action started)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
        string node = Path.Combine(Path.GetDirectoryName(dir), "node.exe");
        string worker = Path.Combine(dir, "worker.mjs");
        string addon = Path.Combine(dir, "demoparser2.node");

        IntPtr sid;
        int profile = CreateAppContainerProfile(ContainerName, "Postplant demo parser", "Postplant demo parser worker", IntPtr.Zero, 0, out sid);
        if (profile == unchecked((int)0x800700b7)) // ERROR_ALREADY_EXISTS
            profile = DeriveAppContainerSidFromAppContainerName(ContainerName, out sid);
        Marshal.ThrowExceptionForHR(profile);
        try
        {
            var identity = new SecurityIdentifier(sid);
            GrantDirectoryRead(dir, identity);
            GrantRead(node, identity, FileSystemRights.ReadAndExecute);
            GrantRead(worker, identity, FileSystemRights.Read);
            GrantRead(Path.Combine(dir, "package.json"), identity, FileSystemRights.Read);
            GrantRead(addon, identity, FileSystemRights.ReadAndExecute);

            // Only Windows opens the original demo. The worker gets its read-only handle as stdin.
            using (var demo = File.Open(demoPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var input = Inheritable(demo.SafeFileHandle.DangerousGetHandle()))
            using (var output = Inheritable(GetStdHandle(-11)))
            using (var errors = Inheritable(GetStdHandle(-12)))
            using (var job = CreateJobObject(IntPtr.Zero, null))
            using (var registry = new RegistryCapability())
            using (var attributes = new Attributes(5))
            {
                if (GetFileType(input.DangerousGetHandle()) != 1) throw new IOException("Choose a regular demo file.");
                if (job.IsInvalid) throw Win32("CreateJobObject");
                var limits = new JobLimits();
                limits.Basic.LimitFlags = 0x2000 | 0x0100 | 0x0008; // Kill on close, process memory, one active process.
                limits.Basic.ActiveProcessLimit = 1;
                limits.ProcessMemory = new UIntPtr(16UL * 1024 * 1024 * 1024);
                Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits))), "SetInformationJobObject");

                var stdio = new[] { input.DangerousGetHandle(), output.DangerousGetHandle(), errors.DangerousGetHandle() };
                attributes.Add(0x00020002, stdio); // PROC_THREAD_ATTRIBUTE_HANDLE_LIST
                attributes.Add(0x00020009, new SecurityCapabilities { AppContainerSid = sid, Capabilities = registry.Handle, Count = 1 });
                attributes.Add(0x0002000d, new[] { job.DangerousGetHandle() }); // PROC_THREAD_ATTRIBUTE_JOB_LIST
                attributes.Add(0x0002000e, 1); // PROCESS_CREATION_CHILD_PROCESS_RESTRICTED
                attributes.Add(0x0002000f, 1); // PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT (LPAC)

                var startup = new StartupInfoEx();
                startup.Info.Size = Marshal.SizeOf(typeof(StartupInfoEx));
                startup.Info.Flags = 0x100; // STARTF_USESTDHANDLES
                startup.Info.Input = stdio[0];
                startup.Info.Output = stdio[1];
                startup.Info.Error = stdio[2];
                startup.Attributes = attributes.Handle;

                var command = new StringBuilder("\"" + node + "\" --max-old-space-size=8000 --preserve-symlinks --preserve-symlinks-main \"" + worker + "\" " + mode);
                // Windows uses LOCALAPPDATA to locate the profile and redirects it inside the container.
                string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string system = Path.GetDirectoryName(Environment.SystemDirectory);
                IntPtr environment = Marshal.StringToHGlobalUni("LOCALAPPDATA=" + local + "\0SystemRoot=" + system + "\0\0");
                ProcessInfo child;
                try
                {
                    // Protect the process and thread handles from other instances of the same AppContainer.
                    var descriptor = WorkerDescriptor();
                    var pin = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
                    const uint flags = 0x00000008 | 0x00080000 | 0x00000400; // Detached, extended startup, Unicode environment.
                    try
                    {
                        var security = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = pin.AddrOfPinnedObject() };
                        var threadSecurity = security;
                        Check(CreateProcess(node, command, ref security, ref threadSecurity, true, flags, environment, dir, ref startup, out child), "CreateProcess (LPAC)");
                    }
                    finally { pin.Free(); }
                }
                finally { Marshal.FreeHGlobal(environment); }

                started();
                using (var process = new SafeFileHandle(child.Process, true))
                using (var thread = new SafeFileHandle(child.Thread, true))
                {
                    uint wait = WaitForSingleObject(process, mode == "header" ? 8000 : ParseTimeoutMs);
                    if (wait == 258) throw new TimeoutException("The demo parser timed out.");
                    Check(wait == 0, "WaitForSingleObject");
                    uint exit;
                    Check(GetExitCodeProcess(process, out exit), "GetExitCodeProcess");
                    return unchecked((int)exit);
                }
            }
        }
        finally { FreeSid(sid); }
    }

    private static byte[] WorkerDescriptor()
    {
        using (var identity = WindowsIdentity.GetCurrent())
        {
            var descriptor = new RawSecurityDescriptor("D:P(A;;GA;;;SY)(A;;GA;;;" + identity.User.Value + ")(A;;RC;;;OW)");
            var bytes = new byte[descriptor.BinaryLength];
            descriptor.GetBinaryForm(bytes, 0);
            return bytes;
        }
    }

    private static void GrantDirectoryRead(string dir, SecurityIdentifier identity)
    {
        var security = Directory.GetAccessControl(dir);
        if (HasGrant(security, identity, FileSystemRights.ReadAndExecute)) return;
        security.AddAccessRule(new FileSystemAccessRule(identity, FileSystemRights.ReadAndExecute, AccessControlType.Allow));
        Directory.SetAccessControl(dir, security);
    }

    private static void GrantRead(string file, SecurityIdentifier identity, FileSystemRights rights)
    {
        var security = File.GetAccessControl(file);
        if (HasGrant(security, identity, rights)) return;
        security.AddAccessRule(new FileSystemAccessRule(identity, rights, AccessControlType.Allow));
        File.SetAccessControl(file, security);
    }

    private static bool HasGrant(FileSystemSecurity security, SecurityIdentifier identity, FileSystemRights rights)
    {
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true, false, typeof(SecurityIdentifier)))
            if (rule.IdentityReference.Equals(identity) && rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & rights) == rights)
                return true;
        return false;
    }

    private static SafeFileHandle Inheritable(IntPtr handle)
    {
        IntPtr self = GetCurrentProcess();
        SafeFileHandle copy;
        Check(DuplicateHandle(self, handle, self, out copy, 0, true, 2), "DuplicateHandle");
        return copy;
    }

    private static Win32Exception Win32(string step)
    {
        int code = Marshal.GetLastWin32Error();
        return new Win32Exception(code, step + " (" + code + "): " + new Win32Exception(code).Message);
    }

    private static void Check(bool success, string step)
    {
        if (!success) throw Win32(step);
    }

    private sealed class RegistryCapability : IDisposable
    {
        public readonly IntPtr Handle;
        private readonly IntPtr groups, sids;
        private readonly uint groupCount, sidCount;

        public RegistryCapability()
        {
            Check(DeriveCapabilitySidsFromName("registryRead", out groups, out groupCount, out sids, out sidCount), "Derive registryRead capability");
            if (sidCount != 1)
            {
                Dispose();
                throw new InvalidOperationException("Windows returned an unexpected registryRead capability.");
            }
            var entry = new SidAndAttributes { Sid = Marshal.ReadIntPtr(sids), Flags = 4 }; // SE_GROUP_ENABLED
            Handle = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SidAndAttributes)));
            Marshal.StructureToPtr(entry, Handle, false);
        }

        public void Dispose()
        {
            Marshal.FreeHGlobal(Handle);
            FreeSids(groups, groupCount);
            FreeSids(sids, sidCount);
        }

        private static void FreeSids(IntPtr array, uint count)
        {
            for (int i = 0; i < count; ++i) LocalFree(Marshal.ReadIntPtr(array, i * IntPtr.Size));
            LocalFree(array);
        }
    }

    private sealed class Attributes : IDisposable
    {
        public readonly IntPtr Handle;
        private readonly List<IntPtr> values = new List<IntPtr>();

        public Attributes(int count)
        {
            IntPtr size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, count, 0, ref size);
            Handle = Marshal.AllocHGlobal(size);
            if (!InitializeProcThreadAttributeList(Handle, count, 0, ref size))
            {
                var error = Win32("InitializeProcThreadAttributeList");
                Marshal.FreeHGlobal(Handle);
                throw error;
            }
        }

        public void Add(int key, IntPtr[] handles)
        {
            IntPtr data = Allocate(handles.Length * IntPtr.Size);
            Marshal.Copy(handles, 0, data, handles.Length);
            Update(key, data, handles.Length * IntPtr.Size);
        }

        public void Add<T>(int key, T value) where T : struct
        {
            int size = Marshal.SizeOf(typeof(T));
            IntPtr data = Allocate(size);
            Marshal.StructureToPtr(value, data, false);
            Update(key, data, size);
        }

        private IntPtr Allocate(int size)
        {
            IntPtr data = Marshal.AllocHGlobal(size);
            values.Add(data);
            return data;
        }

        private void Update(int key, IntPtr data, int size)
        {
            Check(UpdateProcThreadAttribute(Handle, 0, new IntPtr(key), data, new IntPtr(size), IntPtr.Zero, IntPtr.Zero), "UpdateProcThreadAttribute");
        }

        public void Dispose()
        {
            DeleteProcThreadAttributeList(Handle);
            Marshal.FreeHGlobal(Handle);
            foreach (IntPtr data in values) Marshal.FreeHGlobal(data);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        public short Show, ReservedSize;
        public IntPtr ReservedData, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx { public StartupInfo Info; public IntPtr Attributes; }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo { public IntPtr Process, Thread; public uint ProcessId, ThreadId; }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityCapabilities { public IntPtr AppContainerSid, Capabilities; public uint Count, Reserved; }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes { public int Size; public IntPtr Descriptor; public int Inherit; }

    [StructLayout(LayoutKind.Sequential)]
    private struct SidAndAttributes { public IntPtr Sid; public uint Flags; }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobBasicLimits
    {
        public long ProcessUserTime, JobUserTime;
        public uint LimitFlags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits
    {
        public JobBasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int CreateAppContainerProfile(string name, string displayName, string description, IntPtr capabilities, uint count, out IntPtr sid);
    [DllImport("advapi32.dll")]
    private static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernelbase.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern bool DeriveCapabilitySidsFromName(string name, out IntPtr groups, out uint groupCount, out IntPtr sids, out uint sidCount);
    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int stdHandle);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    private static extern uint GetFileType(IntPtr file);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DuplicateHandle(IntPtr fromProcess, IntPtr source, IntPtr toProcess, out SafeFileHandle target, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr key, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string application, StringBuilder command, ref SecurityAttributes processSecurity, ref SecurityAttributes threadSecurity, bool inheritHandles, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInfo process);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref JobLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeFileHandle handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(SafeFileHandle process, out uint exitCode);
}
