using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Web.Script.Serialization;

internal static class NativeHost {
  private const int Limit = 4096;

  private static int Main(string[] args) {
    string reply;
    try {
      reply = Pair(args);
    } catch (Exception) {
      reply = "{\"error\":\"unavailable\"}";
    }
    using (var output = new BinaryWriter(Console.OpenStandardOutput())) {
      byte[] bytes = Encoding.UTF8.GetBytes(reply);
      output.Write(bytes.Length);
      output.Write(bytes);
    }
    return 0;
  }

  private static string Pair(string[] args) {
    string[] rendezvous = File.ReadAllLines(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "rendezvous.txt"));
    if (args.Length == 0 || rendezvous.Length != 2 || args[0] != rendezvous[0] ||
        !System.Text.RegularExpressions.Regex.IsMatch(rendezvous[1], @"\Abrowser-control-[0-9a-f]{64}\z")) {
      throw new InvalidDataException();
    }

    using (var input = new BinaryReader(Console.OpenStandardInput())) {
      int length = input.ReadInt32();
      if (length < 1 || length > Limit) throw new InvalidDataException();
      byte[] message = input.ReadBytes(length);
      if (message.Length != length) throw new EndOfStreamException();
      var json = new JavaScriptSerializer { MaxJsonLength = Limit, RecursionLimit = 4 };
      var request = json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(message));
      if (request == null || request.Count != 2 || !request.ContainsKey("type") ||
          !object.Equals(request["type"], "pair") || !request.ContainsKey("version") ||
          !object.Equals(request["version"], 2)) throw new InvalidDataException();
    }

    using (var pipe = new NamedPipeClientStream(".", rendezvous[1], PipeDirection.InOut)) {
      pipe.Connect(1500);
      byte[] request = Encoding.ASCII.GetBytes("pair\n");
      pipe.Write(request, 0, request.Length);
      pipe.Flush();
      using (var buffer = new MemoryStream()) {
        for (int i = 0; i < Limit; i++) {
          int next = pipe.ReadByte();
          if (next == 10) return Encoding.UTF8.GetString(buffer.ToArray());
          if (next < 0) break;
          buffer.WriteByte((byte)next);
        }
      }
    }
    throw new InvalidDataException();
  }
}
