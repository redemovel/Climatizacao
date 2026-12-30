// PontePHC - liga o PHC (SQL Server) ao Firebase da plataforma de Climatizacao.
// Fase atual: clientes do PHC -> Firestore (colecao "clientes", documentos "phc-<numero>").
// No PHC so LE (nunca escreve). Corre como servico Windows, separado do GuiasAT.
// Compila com o csc.exe do .NET Framework 4.x (sintaxe C# 5) e BouncyCastle.Crypto.dll 1.9.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Data;
using System.Data.SqlClient;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Mail;
using System.Net.Sockets;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Org.BouncyCastle.Crypto;
using Org.BouncyCastle.Crypto.Tls;
using Org.BouncyCastle.OpenSsl;
using Org.BouncyCastle.Security;
using BcX509 = Org.BouncyCastle.X509;

// ---------------------------------------------------------------- configuracao
class Config
{
    Dictionary<string, string> v = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    public string Ficheiro;
    public string Pasta;

    public Config(string ficheiro)
    {
        Ficheiro = ficheiro;
        Pasta = Path.GetDirectoryName(Path.GetFullPath(ficheiro));
        foreach (string l0 in File.ReadAllLines(ficheiro, Encoding.UTF8))
        {
            string l = l0.Trim();
            if (l == "" || l.StartsWith("#") || l.StartsWith(";")) continue;
            int i = l.IndexOf('=');
            if (i <= 0) continue;
            v[l.Substring(0, i).Trim()] = l.Substring(i + 1).Trim();
        }
    }

    public string Get(string k, string omissao)
    {
        string s;
        if (v.TryGetValue(k, out s) && s != "") return s;
        return omissao;
    }

    public int GetInt(string k, int omissao)
    {
        int n;
        return int.TryParse(Get(k, ""), out n) ? n : omissao;
    }

    public bool GetBool(string k, bool omissao)
    {
        string s = Get(k, omissao ? "1" : "0").ToLowerInvariant();
        return s == "1" || s == "sim" || s == "true";
    }

    // Valores secretos podem estar cifrados (dpapi:...) pelo comando /senha.
    public string GetSegredo(string k)
    {
        string s = Get(k, "");
        if (s.StartsWith("dpapi:"))
        {
            byte[] c = Convert.FromBase64String(s.Substring(6));
            byte[] p = System.Security.Cryptography.ProtectedData.Unprotect(c, Entropia,
                System.Security.Cryptography.DataProtectionScope.LocalMachine);
            return Encoding.UTF8.GetString(p);
        }
        return s;
    }

    public static readonly byte[] Entropia = Encoding.UTF8.GetBytes("PontePHC-503198749");

    public string Caminho(string k)
    {
        string s = Get(k, "");
        if (s == "") return "";
        return Path.IsPathRooted(s) ? s : Path.Combine(Pasta, s);
    }

    public bool Simular { get { return GetBool("Simular", true); } }

    public Dictionary<string, string> ComPrefixo(string prefixo)
    {
        Dictionary<string, string> r = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (KeyValuePair<string, string> kv in v)
            if (kv.Key.StartsWith(prefixo, StringComparison.OrdinalIgnoreCase) && kv.Value != "") r[kv.Key.Substring(prefixo.Length)] = kv.Value;
        return r;
    }
}

// ---------------------------------------------------------------- registo
static class Log
{
    static object tranca = new object();
    public static string Pasta = ".";
    public static bool Consola = false;

    // apaga os registos mensais com mais de 6 meses (chamado no arranque)
    public static void Limpar()
    {
        try
        {
            string d = Path.Combine(Pasta, "logs");
            if (!Directory.Exists(d)) return;
            string limite = "PontePHC_" + DateTime.Now.AddMonths(-6).ToString("yyyyMM") + ".log";
            foreach (string f in Directory.GetFiles(d, "PontePHC_??????.log"))
                if (string.CompareOrdinal(Path.GetFileName(f), limite) < 0) File.Delete(f);
        }
        catch { }
    }

    public static void Info(string s) { Escrever("INFO ", s, false); }
    public static void Erro(string s) { Escrever("ERRO ", s, true); }

    static void Escrever(string nivel, string s, bool erro)
    {
        string l = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + nivel + s;
        lock (tranca)
        {
            try
            {
                string d = Path.Combine(Pasta, "logs");
                Directory.CreateDirectory(d);
                File.AppendAllText(Path.Combine(d, "PontePHC_" + DateTime.Now.ToString("yyyyMM") + ".log"), l + "\r\n", Encoding.UTF8);
                if (erro) File.AppendAllText(Path.Combine(Pasta, "PontePHC_ERROS.txt"), l + "\r\n", Encoding.UTF8);
            }
            catch { }
            if (Consola) Console.WriteLine(l);
        }
    }
}

// ---------------------------------------------------------------- JSON (minimo)
static class Json
{
    public static object Ler(string s)
    {
        int i = 0;
        object o = Valor(s, ref i);
        return o;
    }

    static void Espacos(string s, ref int i) { while (i < s.Length && char.IsWhiteSpace(s[i])) i++; }

    static object Valor(string s, ref int i)
    {
        Espacos(s, ref i);
        if (i >= s.Length) throw new FormatException("JSON incompleto");
        char c = s[i];
        if (c == '{')
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            i++; Espacos(s, ref i);
            if (s[i] == '}') { i++; return d; }
            while (true)
            {
                Espacos(s, ref i);
                string k = Cadeia(s, ref i);
                Espacos(s, ref i);
                if (s[i] != ':') throw new FormatException("JSON: falta ':'");
                i++;
                d[k] = Valor(s, ref i);
                Espacos(s, ref i);
                if (s[i] == ',') { i++; continue; }
                if (s[i] == '}') { i++; return d; }
                throw new FormatException("JSON: esperado ',' ou '}'");
            }
        }
        if (c == '[')
        {
            List<object> l = new List<object>();
            i++; Espacos(s, ref i);
            if (s[i] == ']') { i++; return l; }
            while (true)
            {
                l.Add(Valor(s, ref i));
                Espacos(s, ref i);
                if (s[i] == ',') { i++; continue; }
                if (s[i] == ']') { i++; return l; }
                throw new FormatException("JSON: esperado ',' ou ']'");
            }
        }
        if (c == '"') return Cadeia(s, ref i);
        if (s.Substring(i).StartsWith("true")) { i += 4; return true; }
        if (s.Substring(i).StartsWith("false")) { i += 5; return false; }
        if (s.Substring(i).StartsWith("null")) { i += 4; return null; }
        int ini = i;
        while (i < s.Length && "+-0123456789.eE".IndexOf(s[i]) >= 0) i++;
        if (i == ini) throw new FormatException("JSON: caracter inesperado '" + c + "'");
        return double.Parse(s.Substring(ini, i - ini), CultureInfo.InvariantCulture);
    }

    static string Cadeia(string s, ref int i)
    {
        if (s[i] != '"') throw new FormatException("JSON: esperado texto");
        i++;
        StringBuilder sb = new StringBuilder();
        while (s[i] != '"')
        {
            char c = s[i++];
            if (c != '\\') { sb.Append(c); continue; }
            char e = s[i++];
            switch (e)
            {
                case 'n': sb.Append('\n'); break;
                case 'r': sb.Append('\r'); break;
                case 't': sb.Append('\t'); break;
                case 'b': sb.Append('\b'); break;
                case 'f': sb.Append('\f'); break;
                case 'u': sb.Append((char)Convert.ToInt32(s.Substring(i, 4), 16)); i += 4; break;
                default: sb.Append(e); break;
            }
        }
        i++;
        return sb.ToString();
    }

    public static string Texto(string s)
    {
        StringBuilder sb = new StringBuilder("\"");
        foreach (char c in s ?? "")
        {
            if (c == '"') sb.Append("\\\"");
            else if (c == '\\') sb.Append("\\\\");
            else if (c < 0x20) sb.Append("\\u" + ((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.Append('"').ToString();
    }

    public static string Campo(object o, string k)
    {
        Dictionary<string, object> d = o as Dictionary<string, object>;
        object v;
        if (d == null || !d.TryGetValue(k, out v) || v == null) return "";
        return Convert.ToString(v, CultureInfo.InvariantCulture);
    }
}

// ---------------------------------------------------------------- HTTPS (BouncyCastle: TLS 1.2 mesmo no Windows antigo)
class Resposta
{
    public int Estado;
    public string Corpo;
}

static class Raizes
{
    // Certificados-raiz da Google (Google Trust Services). Validos ate 2036.
    static readonly string[] Pem = new string[] {
        // GTS Root R1
        "MIIFVzCCAz+gAwIBAgINAgPlk28xsBNJiGuiFzANBgkqhkiG9w0BAQwFADBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjEwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAwWjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjEwggIiMA0GCSqGSIb3DQEBAQUAA4ICDwAwggIKAoICAQC2EQKLHuOhd5s73L+UPreVp0A8of2C+X0yBoJx9vaMf/vo27xqLpeXo4xL+Sv2sfnOhB2x+cWX3u+58qPpvBKJXqeqUqv4IyfLpLGcY9vXmX7wCl7raKb0xlpHDU0QM+NOsROjyBhsS+z8CZDfnWQpJSMHobTSPS5g4M/SCYe7zUjwTcLCeoiKu7rPWRnWr4+wB7CeMfGCwcDfLqZtbBkOtdh+JhpFAz2weaSUKK0PfyblqAj+lug8aJRT7oM6iCsVlgmy4HqMLnXWnOunVmSPlk9orj2XwoSPwLxAwAtcvfaHszVsrBhQf4TgTM2S0yDpM7xSma8ytSmzJSq0SPly4cpk9+aCEI3oncKKiPo4Zor8Y/kB+Xj9e1x3+naH+uzfsQ55lVe0vSbv1gHR6xYKu44LtcXFilWr06zqkUspzBmkMiVOKvFlRNACzqrOSbTqn3yDsEB750Orp2yjj32JgfpMpf/VjsPOS+C12LOORc92wO1AK/1TD7Cn1TsNsYqiA94xrcx36m97PtbfkSIS5r762DL8EGMUUXLeXdYWk70paDPvOmbsB4om3xPXV2V4J95eSRQAogB/mqghtqmxlbCluQ0WEdrHbEg8QOB+DVrNVjzRlwW5y0vtOUucxD/SVRNuJLDWcfr0wbrM7Rv1/oFB2ACYPTrIrnqYNxgFlQIDAQABo0IwQDAOBgNVHQ8BAf8EBAMCAYYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQU5K8rJnEaK0gnhS9SZizv8IkTcT4wDQYJKoZIhvcNAQEMBQADggIBAJ+qQibbC5u+/x6Wki4+omVKapi6Ist9wTrYggoGxval3sBOh2Z5ofmmWJyq+bXmYOfg6LEeQkEzCzc9zolwFcq1JKjPa7XSQCGYzyI0zzvFIoTgxQ6KfF2I5DUkzps+GlQebtuyh6f88/qBVRRiClmpIgUxPoLW7ttXNLwzldMXG+gnoot7TiYaelpkttGsN/H9oPM47HLwEXWdyzRSjeZ2axfG34arJ45JK3VmgRAhpuo+9K4l/3wV3s6MJT/KYnAK9y8JZgfIPxz88NtFMN9iiMG1D53Dn0reWVlHxYciNuaCp+0KueIHoI17eko8cdLiA6EfMgfdG+RCzgwARWGAtQsgWSl4vflVy2PFPEz0tv/bal8xa5meLMFrUKTX5hgUvYU/Z6tGn6D/Qqc6f1zLXbBwHSs09dR2CQzreExZBfMzQsNhFRAbd03OIozUhfJFfbdT6u9AWpQKXCBfTkBdYiJ23//OYb2MI3jSNwLgjt7RETeJ9r/tSQdirpLsQBqvFAnZ0E6yove+7u7Y/9waLd64NnHi/Hm3lCXRSHNboTXns5lndcEZOitHTtNCjv0xyBZm2tIMPNuzjsmhDYAPexZ3FL//2wmUspO8IFgV6dtxQ/PeEMMA3KgqlbbC1j+Qa3bbbP6MvPJwNQzcmRk13NfIRmPVNnGuV/u3gm3c",
        // GTS Root R3
        "MIICCTCCAY6gAwIBAgINAgPluILrIPglJ209ZjAKBggqhkjOPQQDAzBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjMwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAwWjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjMwdjAQBgcqhkjOPQIBBgUrgQQAIgNiAAQfTzOHMymKoYTey8chWEGJ6ladK0uFxh1MJ7x/JlFyb+Kf1qPKzEUURout736GjOyxfi//qXGdGIRFBEFVbivqJn+7kAHjSxm65FSWRQmx1WyRRK2EE46ajA2ADDL24CejQjBAMA4GA1UdDwEB/wQEAwIBhjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBTB8Sa6oC2uhYHP0/EqEr24Cmf9vDAKBggqhkjOPQQDAwNpADBmAjEA9uEglRR7VKOQFhG/hMjqb2sXnh5GmCCbn9MN2azTL818+FsuVbu/3ZL3pAzcMeGiAjEA/JdmZuVDFhOD3cffL74UOO0BzrEXGhF16b0DjyZ+hOXJYKaV11RZt+cRLInUue4X",
        // GTS Root R4
        "MIICCTCCAY6gAwIBAgINAgPlwGjvYxqccpBQUjAKBggqhkjOPQQDAzBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjQwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAwWjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjQwdjAQBgcqhkjOPQIBBgUrgQQAIgNiAATzdHOnaItgrkO4NcWBMHtLSZ37wWHO5t5GvWvVYRg1rkDdc/eJkTBa6zzuhXyiQHY7qca4R9gq55KRanPpsXI5nymfopjTX15YhmUPoYRlBtHci8nHc8iMai/lxKvRHYqjQjBAMA4GA1UdDwEB/wQEAwIBhjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBSATNbrdP9JNqPV2Py1PsVq8JQdjDAKBggqhkjOPQQDAwNpADBmAjEA6ED/g94D9J+uHXqnLrmvT/aDHQ4thQEd0dlq7A/Cr8deVl5c1RxYIigL9zC2L7F8AjEA8GE8p/SgguMh1YQdc4acLa/KNJvxn7kjNuK8YAOdgLOaVsjh4rsUecrNIdSUtUlD",
    };

    static List<BcX509.X509Certificate> lista;
    public static List<BcX509.X509Certificate> Lista
    {
        get
        {
            if (lista == null)
            {
                lista = new List<BcX509.X509Certificate>();
                foreach (string b in Pem)
                    lista.Add(new BcX509.X509CertificateParser().ReadCertificate(Convert.FromBase64String(b)));
            }
            return lista;
        }
    }
}

class AutServidor : TlsAuthentication
{
    string host;
    Config cfg;

    public AutServidor(string h, Config c) { host = h; cfg = c; }

    static string Sha256(byte[] b)
    {
        using (System.Security.Cryptography.SHA256 sha = System.Security.Cryptography.SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(b)).Replace("-", "");
    }

    static bool NomeOk(BcX509.X509Certificate c, string host)
    {
        List<string> nomes = new List<string>();
        ICollection san = c.GetSubjectAlternativeNames();
        if (san != null)
            foreach (object o in san)
            {
                IList par = o as IList;
                if (par != null && par.Count >= 2 && Convert.ToInt32(par[0]) == 2) nomes.Add(Convert.ToString(par[1]));
            }
        foreach (string n in nomes)
        {
            if (n.Equals(host, StringComparison.OrdinalIgnoreCase)) return true;
            if (n.StartsWith("*.") && host.EndsWith(n.Substring(1), StringComparison.OrdinalIgnoreCase) &&
                host.Substring(0, host.Length - n.Length + 1).IndexOf('.') < 0) return true;
        }
        return false;
    }

    static bool MesmaChave(BcX509.X509Certificate a, BcX509.X509Certificate b)
    {
        return a.GetPublicKey().Equals(b.GetPublicKey());
    }

    // A cadeia enviada pelo servidor tem de chegar a uma raiz conhecida, com todas as assinaturas validas.
    static bool CadeiaConfiavel(List<BcX509.X509Certificate> cs)
    {
        for (int i = 0; i < cs.Count; i++)
        {
            BcX509.X509Certificate c = cs[i];
            if (!c.IsValidNow) return false;
            foreach (BcX509.X509Certificate r in Raizes.Lista)
            {
                if (i > 0 && MesmaChave(c, r)) return true;
                if (c.IssuerDN.Equivalent(r.SubjectDN))
                {
                    try { c.Verify(r.GetPublicKey()); return true; } catch { }
                }
            }
            if (i + 1 >= cs.Count) return false;
            if (!c.IssuerDN.Equivalent(cs[i + 1].SubjectDN)) return false;
            try { c.Verify(cs[i + 1].GetPublicKey()); } catch { return false; }
        }
        return false;
    }

    public void NotifyServerCertificate(Certificate cadeia)
    {
        if (cadeia == null || cadeia.IsEmpty) throw new TlsFatalAlert(AlertDescription.bad_certificate);
        List<BcX509.X509Certificate> cs = new List<BcX509.X509Certificate>();
        for (int i = 0; i < cadeia.Length; i++) cs.Add(new BcX509.X509Certificate(cadeia.GetCertificateAt(i)));
        string imp = Sha256(cs[0].GetEncoded());
        foreach (string s in cfg.Get("ImpressoesDigitais", "").Split(','))
            if (s.Trim() != "" && s.Trim().Replace(":", "").Equals(imp, StringComparison.OrdinalIgnoreCase)) return;
        bool nome = NomeOk(cs[0], host);
        bool cadeiaOk = CadeiaConfiavel(cs);
        if (nome && cadeiaOk) return;
        Log.Erro("Certificado de " + host + " nao validado (nome " + (nome ? "ok" : "NAO corresponde") +
                 ", cadeia " + (cadeiaOk ? "ok" : "NAO chega a uma raiz Google") + "). Impressao digital SHA-256: " + imp);
        throw new TlsFatalAlert(AlertDescription.bad_certificate);
    }

    public TlsCredentials GetClientCredentials(CertificateRequest pedido) { return null; }
}

class ClienteTls : DefaultTlsClient
{
    string host; Config cfg;
    public ClienteTls(string h, Config c) { host = h; cfg = c; }

    public override IDictionary GetClientExtensions()
    {
        IDictionary ext = TlsExtensionsUtilities.EnsureExtensionsInitialised(base.GetClientExtensions());
        IList nomes = new ArrayList();
        nomes.Add(new ServerName(NameType.host_name, host));
        TlsExtensionsUtilities.AddServerNameExtension(ext, new ServerNameList(nomes));
        return ext;
    }

    public override TlsAuthentication GetAuthentication() { return new AutServidor(host, cfg); }
}

static class Https
{
    public static Resposta Pedir(Config cfg, string host, string metodo, string caminho, string tipo, string corpo, string token)
    {
        int porta = cfg.GetInt("PortaHttps", 443);
        byte[] b = Encoding.UTF8.GetBytes(corpo ?? "");
        StringBuilder cab = new StringBuilder();
        cab.Append(metodo + " " + caminho + " HTTP/1.1\r\n");
        cab.Append("Host: " + host + (porta == 443 ? "" : ":" + porta) + "\r\n");
        cab.Append("User-Agent: PontePHC/1.0\r\n");
        cab.Append("Accept: application/json\r\n");
        if (token != null) cab.Append("Authorization: Bearer " + token + "\r\n");
        if (corpo != null) cab.Append("Content-Type: " + tipo + "\r\nContent-Length: " + b.Length + "\r\n");
        cab.Append("Connection: close\r\n\r\n");

        using (TcpClient tcp = new TcpClient())
        {
            IAsyncResult ar = tcp.BeginConnect(cfg.Get("LigarA", host), porta, null, null);
            if (!ar.AsyncWaitHandle.WaitOne(15000)) throw new IOException("Sem resposta de " + host + ":" + porta + " em 15 s.");
            tcp.EndConnect(ar);
            tcp.ReceiveTimeout = 60000;
            tcp.SendTimeout = 60000;
            TlsClientProtocol tls = new TlsClientProtocol(tcp.GetStream(), new SecureRandom());
            tls.Connect(new ClienteTls(host, cfg));
            Stream s = tls.Stream;
            byte[] c = Encoding.ASCII.GetBytes(cab.ToString());
            s.Write(c, 0, c.Length);
            if (corpo != null) s.Write(b, 0, b.Length);
            s.Flush();
            MemoryStream ms = new MemoryStream();
            byte[] buf = new byte[16384];
            try
            {
                int n;
                while ((n = s.Read(buf, 0, buf.Length)) > 0) ms.Write(buf, 0, n);
            }
            catch (IOException) { if (ms.Length == 0) throw; }
            try { tls.Close(); } catch { }
            return Interpretar(ms.ToArray());
        }
    }

    static Resposta Interpretar(byte[] bruto)
    {
        int fim = -1;
        for (int i = 0; i + 3 < bruto.Length; i++)
            if (bruto[i] == 13 && bruto[i + 1] == 10 && bruto[i + 2] == 13 && bruto[i + 3] == 10) { fim = i; break; }
        if (fim < 0) throw new IOException("Resposta HTTP invalida (" + bruto.Length + " bytes).");
        string cab = Encoding.ASCII.GetString(bruto, 0, fim);
        byte[] corpo = new byte[bruto.Length - fim - 4];
        Array.Copy(bruto, fim + 4, corpo, 0, corpo.Length);
        if (Regex.IsMatch(cab, @"(?im)^Transfer-Encoding:\s*chunked"))
        {
            MemoryStream ms = new MemoryStream();
            int p = 0;
            while (p < corpo.Length)
            {
                int e = p;
                while (e + 1 < corpo.Length && !(corpo[e] == 13 && corpo[e + 1] == 10)) e++;
                string t = Encoding.ASCII.GetString(corpo, p, e - p).Split(';')[0].Trim();
                int tam = t == "" ? 0 : int.Parse(t, NumberStyles.HexNumber);
                p = e + 2;
                if (tam == 0) break;
                if (p + tam > corpo.Length) tam = corpo.Length - p;
                ms.Write(corpo, p, tam);
                p += tam + 2;
            }
            corpo = ms.ToArray();
        }
        Resposta r = new Resposta();
        Match m = Regex.Match(cab, @"^HTTP/\d\.\d\s+(\d{3})");
        if (!m.Success) throw new IOException("Resposta HTTP sem estado: " + cab.Split('\r')[0]);
        r.Estado = int.Parse(m.Groups[1].Value);
        r.Corpo = Encoding.UTF8.GetString(corpo);
        return r;
    }
}

// ---------------------------------------------------------------- Google: conta de servico (OAuth2 JWT)
class ContaServico
{
    Config cfg;
    public string Email, ProjetoDaChave;
    AsymmetricKeyParameter chave;
    string tokenUri;
    string token;
    DateTime expira = DateTime.MinValue;

    public ContaServico(Config c)
    {
        cfg = c;
        string f = cfg.Caminho("ChaveServico");
        if (f == "" || !File.Exists(f)) throw new Exception("Ficheiro da chave de servico do Firebase nao encontrado (chave ChaveServico): " + f);
        object j = Json.Ler(File.ReadAllText(f, Encoding.UTF8));
        Email = Json.Campo(j, "client_email");
        ProjetoDaChave = Json.Campo(j, "project_id");
        tokenUri = Json.Campo(j, "token_uri");
        if (tokenUri == "") tokenUri = "https://oauth2.googleapis.com/token";
        string pem = Json.Campo(j, "private_key");
        if (Email == "" || pem == "") throw new Exception("A chave de servico nao tem client_email/private_key. E o ficheiro JSON certo?");
        object o = new PemReader(new StringReader(pem)).ReadObject();
        chave = o is AsymmetricCipherKeyPair ? ((AsymmetricCipherKeyPair)o).Private : o as AsymmetricKeyParameter;
        if (chave == null) throw new Exception("Nao foi possivel ler a chave privada da conta de servico.");
    }

    static string B64Url(byte[] b)
    {
        return Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    public string Token()
    {
        if (token != null && DateTime.UtcNow < expira) return token;
        Uri u = new Uri(cfg.Get("TokenUri", tokenUri));
        long agora = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds;
        string cab = B64Url(Encoding.UTF8.GetBytes("{\"alg\":\"RS256\",\"typ\":\"JWT\"}"));
        string dados = B64Url(Encoding.UTF8.GetBytes(
            "{\"iss\":" + Json.Texto(Email) +
            ",\"scope\":\"https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging\"" +
            ",\"aud\":" + Json.Texto(tokenUri) +
            ",\"iat\":" + agora + ",\"exp\":" + (agora + 3600) + "}"));
        ISigner s = SignerUtilities.GetSigner("SHA-256withRSA");
        s.Init(true, chave);
        byte[] b = Encoding.ASCII.GetBytes(cab + "." + dados);
        s.BlockUpdate(b, 0, b.Length);
        string jwt = cab + "." + dados + "." + B64Url(s.GenerateSignature());
        string corpo = "grant_type=" + Uri.EscapeDataString("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + jwt;
        Resposta r = Https.Pedir(cfg, u.Host, "POST", u.AbsolutePath, "application/x-www-form-urlencoded", corpo, null);
        if (r.Estado != 200) throw new Exception("Google recusou a autenticacao (HTTP " + r.Estado + "): " + Resumir(r.Corpo));
        object j = Json.Ler(r.Corpo);
        token = Json.Campo(j, "access_token");
        double seg;
        double.TryParse(Json.Campo(j, "expires_in"), NumberStyles.Any, CultureInfo.InvariantCulture, out seg);
        expira = DateTime.UtcNow.AddSeconds(Math.Max(60, seg - 120));
        return token;
    }

    public static string Resumir(string s)
    {
        s = (s ?? "").Replace("\r", " ").Replace("\n", " ");
        return s.Length > 400 ? s.Substring(0, 400) + "..." : s;
    }
}

// ---------------------------------------------------------------- Firestore (REST)
class Documento
{
    public string Id;
    public List<string> Campos = new List<string>();      // nomes (updateMask)
    public StringBuilder Json = new StringBuilder();       // "campo":{valor},...

    void Por(string k, string valor)
    {
        if (Json.Length > 0) Json.Append(',');
        Json.Append(global::Json.Texto(k)).Append(':').Append(valor);
        Campos.Add(k);
    }
    public void Texto(string k, string v) { Por(k, "{\"stringValue\":" + global::Json.Texto(v ?? "") + "}"); }
    public void Bool(string k, bool v) { Por(k, "{\"booleanValue\":" + (v ? "true" : "false") + "}"); }
    public void Nulo(string k) { Por(k, "{\"nullValue\":null}"); }
    public void Lista(string k, List<string> l)
    {
        StringBuilder sb = new StringBuilder();
        foreach (string s in l) { if (sb.Length > 0) sb.Append(','); sb.Append("{\"stringValue\":").Append(global::Json.Texto(s)).Append('}'); }
        Por(k, "{\"arrayValue\":{\"values\":[" + sb + "]}}");
    }
    public void Inteiro(string k, long v) { Por(k, "{\"integerValue\":\"" + v + "\"}"); }
    public void Decimal(string k, decimal v) { Por(k, "{\"doubleValue\":" + v.ToString(CultureInfo.InvariantCulture) + "}"); }
    public static string ValorData(DateTime d)
    {
        return "{\"timestampValue\":\"" + d.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture) + "\"}";
    }
    public void Data(string k, DateTime? d) { Por(k, d.HasValue ? ValorData(d.Value) : "{\"nullValue\":null}"); }
    public string ComoMapa() { return "{\"mapValue\":{\"fields\":{" + Json + "}}}"; }
    public void Mapa(string k, Documento m) { Por(k, m.ComoMapa()); }
    // só alguns campos de um mapa (updateMask «k.campo»): o resto do mapa fica como está
    public void MapaParcial(string k, Documento m)
    {
        if (Json.Length > 0) Json.Append(',');
        Json.Append(global::Json.Texto(k)).Append(':').Append(m.ComoMapa());
        foreach (string c in m.Campos) Campos.Add(k + "." + c);
    }
    public void ListaMapas(string k, List<Documento> l)
    {
        StringBuilder sb = new StringBuilder();
        foreach (Documento m in l) { if (sb.Length > 0) sb.Append(','); sb.Append(m.ComoMapa()); }
        Por(k, "{\"arrayValue\":{\"values\":[" + sb + "]}}");
    }
    // Transformacoes extra (ex.: acrescentar ao historico sem o reescrever).
    public List<string> Transformacoes = new List<string>();
    public void Acrescentar(string k, Documento elemento)
    {
        Transformacoes.Add("{\"fieldPath\":" + global::Json.Texto(k) + ",\"appendMissingElements\":{\"values\":[" + elemento.ComoMapa() + "]}}");
    }
    public void Incrementar(string k, decimal v)
    {
        Transformacoes.Add("{\"fieldPath\":" + global::Json.Texto(k) + ",\"increment\":{\"doubleValue\":" + v.ToString(CultureInfo.InvariantCulture) + "}}");
    }
    public void HoraServidor(string k)
    {
        Transformacoes.Add("{\"fieldPath\":" + global::Json.Texto(k) + ",\"setToServerValue\":\"REQUEST_TIME\"}");
    }
}

class Firestore
{
    Config cfg;
    ContaServico conta;
    public string Projeto;
    string host;

    public Firestore(Config c)
    {
        cfg = c;
        conta = new ContaServico(c);
        Projeto = cfg.Get("FirebaseProjeto", "climatizacao-c482a");
        if (conta.ProjetoDaChave != "" && conta.ProjetoDaChave != Projeto)
            throw new Exception("A chave de servico e do projeto " + conta.ProjetoDaChave + ", mas FirebaseProjeto=" + Projeto + ".");
        host = cfg.Get("FirestoreServidor", "firestore.googleapis.com");
    }

    string Base { get { return "/v1/projects/" + Projeto + "/databases/(default)/documents"; } }

    // Cria ou atualiza (so os campos indicados; os restantes campos do documento ficam intactos).
    public void Gravar(string colecao, List<Documento> docs)
    {
        if (docs.Count == 0) return;
        StringBuilder sb = new StringBuilder("{\"writes\":[");
        for (int i = 0; i < docs.Count; i++)
        {
            Documento d = docs[i];
            if (i > 0) sb.Append(',');
            sb.Append("{\"update\":{\"name\":").Append(Json.Texto("projects/" + Projeto + "/databases/(default)/documents/" + colecao + "/" + d.Id));
            sb.Append(",\"fields\":{").Append(d.Json).Append("}},\"updateMask\":{\"fieldPaths\":[");
            for (int k = 0; k < d.Campos.Count; k++) { if (k > 0) sb.Append(','); sb.Append(Json.Texto(d.Campos[k])); }
            sb.Append("]},\"updateTransforms\":[{\"fieldPath\":\"sincronizadoEm\",\"setToServerValue\":\"REQUEST_TIME\"}");
            foreach (string t in d.Transformacoes) sb.Append(',').Append(t);
            sb.Append("]}");
        }
        sb.Append("]}");
        Resposta r = Https.Pedir(cfg, host, "POST", Base + ":commit", "application/json; charset=utf-8", sb.ToString(), conta.Token());
        if (r.Estado != 200) throw new Exception("Firestore recusou a gravacao (HTTP " + r.Estado + "): " + ContaServico.Resumir(r.Corpo));
    }

    // Apaga documentos (ids) de uma coleção.
    public void Apagar(string colecao, List<string> ids)
    {
        if (ids.Count == 0) return;
        StringBuilder sb = new StringBuilder("{\"writes\":[");
        for (int i = 0; i < ids.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append("{\"delete\":").Append(Json.Texto("projects/" + Projeto + "/databases/(default)/documents/" + colecao + "/" + ids[i])).Append("}");
        }
        sb.Append("]}");
        Resposta r = Https.Pedir(cfg, host, "POST", Base + ":commit", "application/json; charset=utf-8", sb.ToString(), conta.Token());
        if (r.Estado != 200) throw new Exception("Firestore recusou apagar (HTTP " + r.Estado + "): " + ContaServico.Resumir(r.Corpo));
    }

    // Le varios documentos de uma vez; devolve so os que existem (id -> campos).
    // caminho: a chave do resultado é o caminho a seguir à coleção (para ids com subcoleções, ex.: «X/privado/phc»)
    public Dictionary<string, Dictionary<string, object>> LerVarios(string colecao, List<string> ids, bool caminho = false)
    {
        Dictionary<string, Dictionary<string, object>> r = new Dictionary<string, Dictionary<string, object>>();
        if (ids.Count == 0) return r;
        StringBuilder sb = new StringBuilder("{\"documents\":[");
        for (int i = 0; i < ids.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(Json.Texto("projects/" + Projeto + "/databases/(default)/documents/" + colecao + "/" + ids[i]));
        }
        sb.Append("]}");
        Resposta res = Https.Pedir(cfg, host, "POST", Base + ":batchGet", "application/json; charset=utf-8", sb.ToString(), conta.Token());
        if (res.Estado != 200) throw new Exception("Firestore recusou a leitura (HTTP " + res.Estado + "): " + ContaServico.Resumir(res.Corpo));
        List<object> l = Json.Ler(res.Corpo) as List<object>;
        if (l == null) return r;
        foreach (object o in l)
        {
            Dictionary<string, object> e = o as Dictionary<string, object>;
            object f;
            if (e == null || !e.TryGetValue("found", out f)) continue;
            Dictionary<string, object> doc = f as Dictionary<string, object>;
            string nome = Json.Campo(doc, "name");
            object campos;
            doc.TryGetValue("fields", out campos);
            string marca = "/documents/" + colecao + "/";
            string chave = caminho && nome.IndexOf(marca) >= 0 ? nome.Substring(nome.IndexOf(marca) + marca.Length) : nome.Substring(nome.LastIndexOf('/') + 1);
            r[chave] = (campos as Dictionary<string, object>) ?? new Dictionary<string, object>();
        }
        return r;
    }

    // Lista uma colecao pequena (ex.: utilizadores), ate 300 documentos.
    public List<KeyValuePair<string, Dictionary<string, object>>> Listar(string colecao)
    {
        List<KeyValuePair<string, Dictionary<string, object>>> r = new List<KeyValuePair<string, Dictionary<string, object>>>();
        Resposta res = Https.Pedir(cfg, host, "GET", Base + "/" + colecao + "?pageSize=300", null, null, conta.Token());
        if (res.Estado != 200) throw new Exception("Firestore recusou a leitura de " + colecao + " (HTTP " + res.Estado + "): " + ContaServico.Resumir(res.Corpo));
        Dictionary<string, object> j = Json.Ler(res.Corpo) as Dictionary<string, object>;
        object docs;
        if (j == null || !j.TryGetValue("documents", out docs)) return r;
        foreach (object o in (List<object>)docs)
        {
            Dictionary<string, object> doc = (Dictionary<string, object>)o;
            string nome = Json.Campo(doc, "name");
            object campos;
            doc.TryGetValue("fields", out campos);
            r.Add(new KeyValuePair<string, Dictionary<string, object>>(nome.Substring(nome.LastIndexOf('/') + 1), (campos as Dictionary<string, object>) ?? new Dictionary<string, object>()));
        }
        return r;
    }

    // Documentos de uma colecao com campo == valor (texto), ate 'max'.
    public List<KeyValuePair<string, Dictionary<string, object>>> Consultar(string colecao, string campo, string valor, int max)
    {
        List<KeyValuePair<string, Dictionary<string, object>>> r = new List<KeyValuePair<string, Dictionary<string, object>>>();
        string q = "{\"structuredQuery\":{\"from\":[{\"collectionId\":" + Json.Texto(colecao) + "}],\"where\":{\"fieldFilter\":{\"field\":{\"fieldPath\":" +
                   Json.Texto(campo) + "},\"op\":\"EQUAL\",\"value\":{\"stringValue\":" + Json.Texto(valor) + "}}},\"limit\":" + max + "}}";
        Resposta res = Https.Pedir(cfg, host, "POST", Base + ":runQuery", "application/json; charset=utf-8", q, conta.Token());
        if (res.Estado != 200) throw new Exception("Firestore recusou a consulta de " + colecao + " (HTTP " + res.Estado + "): " + ContaServico.Resumir(res.Corpo));
        List<object> l = Json.Ler(res.Corpo) as List<object>;
        if (l == null) return r;
        foreach (object o in l)
        {
            Dictionary<string, object> e = o as Dictionary<string, object>;
            object dd;
            if (e == null || !e.TryGetValue("document", out dd)) continue;
            Dictionary<string, object> doc = (Dictionary<string, object>)dd;
            string nome = Json.Campo(doc, "name");
            object campos;
            doc.TryGetValue("fields", out campos);
            r.Add(new KeyValuePair<string, Dictionary<string, object>>(nome.Substring(nome.LastIndexOf('/') + 1), (campos as Dictionary<string, object>) ?? new Dictionary<string, object>()));
        }
        return r;
    }

    // Documentos com campo (data) depois de «desde», por ordem crescente desse campo.
    public List<KeyValuePair<string, Dictionary<string, object>>> ConsultarDesde(string colecao, string campo, DateTime desde, int max)
    { return ConsultarData(colecao, campo, "GREATER_THAN", desde, max); }
    public List<KeyValuePair<string, Dictionary<string, object>>> ConsultarAntes(string colecao, string campo, DateTime ate, int max)
    { return ConsultarData(colecao, campo, "LESS_THAN", ate, max); }
    // campo diferente de um texto (ex.: folhas que não vieram do PHC: criadoPor != 'phc')
    public List<KeyValuePair<string, Dictionary<string, object>>> ConsultarDiferente(string colecao, string campo, string valor, int max)
    {
        string q = "{\"structuredQuery\":{\"from\":[{\"collectionId\":" + Json.Texto(colecao) + "}],\"where\":{\"fieldFilter\":{\"field\":{\"fieldPath\":" +
                   Json.Texto(campo) + "},\"op\":\"NOT_EQUAL\",\"value\":{\"stringValue\":" + Json.Texto(valor) + "}}},\"limit\":" + max + "}}";
        return CorrerConsulta(colecao, q);
    }
    // Consulta com seleção de campos (menos dados): filtro em JSON do Firestore (ou null para todos)
    public List<KeyValuePair<string, Dictionary<string, object>>> ConsultarSel(string colecao, string filtro, string[] campos, int max)
    {
        StringBuilder sel = new StringBuilder();
        foreach (string c in campos) { if (sel.Length > 0) sel.Append(','); sel.Append("{\"fieldPath\":").Append(Json.Texto(c)).Append('}'); }
        string q = "{\"structuredQuery\":{\"select\":{\"fields\":[" + sel + "]},\"from\":[{\"collectionId\":" + Json.Texto(colecao) + "}]" +
                   (filtro != null ? ",\"where\":" + filtro : "") + ",\"limit\":" + max + "}}";
        return CorrerConsulta(colecao, q);
    }
    public static string FiltroDataDesde(string campo, DateTime desde)
    {
        return "{\"fieldFilter\":{\"field\":{\"fieldPath\":" + Json.Texto(campo) + "},\"op\":\"GREATER_THAN_OR_EQUAL\",\"value\":{\"timestampValue\":" +
               Json.Texto(desde.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fffffff'Z'", CultureInfo.InvariantCulture)) + "}}}";
    }
    public static string FiltroIgual(string campo, string valor)
    {
        return "{\"fieldFilter\":{\"field\":{\"fieldPath\":" + Json.Texto(campo) + "},\"op\":\"EQUAL\",\"value\":{\"stringValue\":" + Json.Texto(valor) + "}}}";
    }

    // campo numérico diferente de zero (inteiro ou decimal)
    public List<KeyValuePair<string, Dictionary<string, object>>> ConsultarNaoZero(string colecao, string campo, int max)
    {
        string q = "{\"structuredQuery\":{\"from\":[{\"collectionId\":" + Json.Texto(colecao) + "}],\"where\":{\"fieldFilter\":{\"field\":{\"fieldPath\":" +
                   Json.Texto(campo) + "},\"op\":\"NOT_EQUAL\",\"value\":{\"doubleValue\":0}}},\"limit\":" + max + "}}";
        return CorrerConsulta(colecao, q);
    }
    List<KeyValuePair<string, Dictionary<string, object>>> CorrerConsulta(string colecao, string q)
    {
        List<KeyValuePair<string, Dictionary<string, object>>> r = new List<KeyValuePair<string, Dictionary<string, object>>>();
        Resposta res = Https.Pedir(cfg, host, "POST", Base + ":runQuery", "application/json; charset=utf-8", q, conta.Token());
        if (res.Estado != 200) throw new Exception("Firestore recusou a consulta de " + colecao + " (HTTP " + res.Estado + "): " + ContaServico.Resumir(res.Corpo));
        List<object> l = Json.Ler(res.Corpo) as List<object>;
        if (l == null) return r;
        foreach (object o in l)
        {
            Dictionary<string, object> e = o as Dictionary<string, object>;
            object dd;
            if (e == null || !e.TryGetValue("document", out dd)) continue;
            Dictionary<string, object> doc = (Dictionary<string, object>)dd;
            string nome = Json.Campo(doc, "name");
            object campos;
            doc.TryGetValue("fields", out campos);
            r.Add(new KeyValuePair<string, Dictionary<string, object>>(nome.Substring(nome.LastIndexOf('/') + 1), (campos as Dictionary<string, object>) ?? new Dictionary<string, object>()));
        }
        return r;
    }
    List<KeyValuePair<string, Dictionary<string, object>>> ConsultarData(string colecao, string campo, string op, DateTime desde, int max)
    {
        List<KeyValuePair<string, Dictionary<string, object>>> r = new List<KeyValuePair<string, Dictionary<string, object>>>();
        string q = "{\"structuredQuery\":{\"from\":[{\"collectionId\":" + Json.Texto(colecao) + "}],\"where\":{\"fieldFilter\":{\"field\":{\"fieldPath\":" +
                   Json.Texto(campo) + "},\"op\":" + Json.Texto(op) + ",\"value\":{\"timestampValue\":" + Json.Texto(desde.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fffffff'Z'", CultureInfo.InvariantCulture)) + "}}}," +
                   "\"orderBy\":[{\"field\":{\"fieldPath\":" + Json.Texto(campo) + "},\"direction\":\"ASCENDING\"}],\"limit\":" + max + "}}";
        Resposta res = Https.Pedir(cfg, host, "POST", Base + ":runQuery", "application/json; charset=utf-8", q, conta.Token());
        if (res.Estado != 200) throw new Exception("Firestore recusou a consulta de " + colecao + " (HTTP " + res.Estado + "): " + ContaServico.Resumir(res.Corpo));
        List<object> l = Json.Ler(res.Corpo) as List<object>;
        if (l == null) return r;
        foreach (object o in l)
        {
            Dictionary<string, object> e = o as Dictionary<string, object>;
            object dd;
            if (e == null || !e.TryGetValue("document", out dd)) continue;
            Dictionary<string, object> doc = (Dictionary<string, object>)dd;
            string nome = Json.Campo(doc, "name");
            object campos;
            doc.TryGetValue("fields", out campos);
            r.Add(new KeyValuePair<string, Dictionary<string, object>>(nome.Substring(nome.LastIndexOf('/') + 1), (campos as Dictionary<string, object>) ?? new Dictionary<string, object>()));
        }
        return r;
    }

    // Valor simples de um campo devolvido pela API (stringValue, integerValue, booleanValue...).
    public static string Valor(Dictionary<string, object> campos, string k)
    {
        object v;
        if (campos == null || !campos.TryGetValue(k, out v)) return "";
        Dictionary<string, object> d = v as Dictionary<string, object>;
        if (d == null) return "";
        foreach (KeyValuePair<string, object> kv in d)
        {
            if (kv.Value == null) return "";
            if (kv.Value is bool) return (bool)kv.Value ? "true" : "false";
            return Convert.ToString(kv.Value, CultureInfo.InvariantCulture);
        }
        return "";
    }

    // Token de acesso da conta de servico (tambem serve para os avisos no telemovel, FCM).
    public string TokenAcesso() { return conta.Token(); }

    // Lista de textos de um campo arrayValue (ex.: uids).
    public static List<string> Textos(Dictionary<string, object> campos, string k)
    {
        List<string> r = new List<string>();
        object v, av, vals;
        if (campos == null || !campos.TryGetValue(k, out v)) return r;
        Dictionary<string, object> a = v as Dictionary<string, object>;
        if (a == null || !a.TryGetValue("arrayValue", out av)) return r;
        Dictionary<string, object> m = av as Dictionary<string, object>;
        if (m == null || !m.TryGetValue("values", out vals) || !(vals is List<object>)) return r;
        foreach (object x in (List<object>)vals)
        {
            Dictionary<string, object> d = x as Dictionary<string, object>;
            object t;
            if (d != null && d.TryGetValue("stringValue", out t) && t != null) r.Add(Convert.ToString(t, CultureInfo.InvariantCulture));
        }
        return r;
    }

    // So le 1 documento de utilizadores: confirma ligacao, certificado e chave.
    public string Testar()
    {
        Resposta r = Https.Pedir(cfg, host, "GET", Base + "/utilizadores?pageSize=1", null, null, conta.Token());
        if (r.Estado != 200) throw new Exception("HTTP " + r.Estado + ": " + ContaServico.Resumir(r.Corpo));
        return "Firestore do projeto " + Projeto + " acessivel com a conta " + conta.Email + ".";
    }
}

// ---------------------------------------------------------------- clientes do PHC
class ClientePHC
{
    public long No;
    public int Estab;
    public string Nome = "", Ncont = "", Morada = "", Local = "", CodPost = "", Telefone = "", Email = "", Contacto = "";
    public bool Inativo;
    public DateTime Data;
    public string Hora = "";
}

// Ponto onde a sincronizacao ficou (ultimo cliente enviado, pela data/hora de alteracao no PHC).
class Marca
{
    public DateTime Data = new DateTime(1900, 1, 1);
    public string Hora = "";
    public long No = -1;

    public static Marca Ler(string f)
    {
        Marca m = new Marca();
        if (!File.Exists(f)) return m;
        string[] p = File.ReadAllText(f).Trim().Split('|');
        if (p.Length == 3)
        {
            m.Data = DateTime.ParseExact(p[0], "yyyy-MM-dd", CultureInfo.InvariantCulture);
            m.Hora = p[1];
            m.No = long.Parse(p[2]);
        }
        return m;
    }

    public void Gravar(string f)
    {
        File.WriteAllText(f, Data.ToString("yyyy-MM-dd") + "|" + Hora + "|" + No);
    }

    public override string ToString() { return Data.ToString("yyyy-MM-dd") + " " + Hora + " n." + No; }
}

interface IFonteClientes
{
    List<ClientePHC> Seguintes(Marca desde, int max);
    // Clientes com documentos (faturas/dossiers das series configuradas) desde a data, excluindo os ja enviados.
    List<ClientePHC> ComDocumentosRecentes(DateTime desde, HashSet<long> jaEnviados, int max);
    int Total();
}

// =====================================================================================
// FASE 5 — escrita no PHC, só na base de TESTE (BaseTestePHC, por omissão «TESTE»).
// Regras: o nome da base tem de conter «TESTE» e ser diferente da base de leitura (ARPURO); qualquer
// escrita é feita numa transação (ou fica tudo, ou nada). Na base de produção só se lê.
// =====================================================================================
partial class EscritaTeste
{
    Config cfg;
    // Producao = escreve na base de produção (ARPURO), só depois do corte com a NetWorker (EscreverProducao=1).
    // Os resultados vão para o campo «phc» (em vez de «phcTeste») e as marcas para ficheiros próprios.
    public readonly bool Producao;
    // a verificação da base de destino é feita logo ao criar, antes de qualquer ligação
    public EscritaTeste(Config c) : this(c, false) { }
    public EscritaTeste(Config c, bool producao) { cfg = c; Producao = producao; if (producao) ConfirmarProducao(); else Confirmar(); }
    public string BaseAlvo { get { return Producao ? BaseLeitura : BaseTeste; } }
    public string Campo { get { return Producao ? "phc" : "phcTeste"; } }
    public string Rotulo { get { return Producao ? "PRODUCAO" : "TESTE"; } }
    string FicheiroMarca(string nome) { return Path.Combine(cfg.Pasta, Producao ? nome.Replace("_teste", "_producao") : nome); }
    // a produção só trata documentos criados a partir do dia do corte (DataCorte no PontePHC.ini)
    public DateTime DataCorte
    {
        get
        {
            DateTime d;
            if (!DateTime.TryParseExact(cfg.Get("DataCorte", "").Trim(), new[] { "yyyy-MM-dd", "yyyy-MM-dd HH:mm" }, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out d))
                throw new Exception("DataCorte em falta ou invalida no PontePHC.ini (ex.: DataCorte=2027-01-04).");
            return d;
        }
    }
    DateTime Desde(string fMarca)
    {
        if (File.Exists(fMarca)) return DateTime.Parse(File.ReadAllText(fMarca).Trim(), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);
        return Producao ? DataCorte.ToUniversalTime() : DateTime.UtcNow.AddDays(-cfg.GetInt("EscreverTesteDias", 7));
    }
    // Produção: três chaves no PontePHC.ini, todas obrigatórias — EscreverProducao=1, BaseProducaoPHC = o nome exato da base
    // de leitura (ARPURO) e DataCorte; e a escrita de testes desligada.
    void ConfirmarProducao()
    {
        if (cfg.Get("EscreverProducao", "0") != "1") throw new Exception("EscreverProducao=1 em falta: escrita na base de producao recusada.");
        string b = cfg.Get("BaseProducaoPHC", "").Trim();
        if (b == "" || !string.Equals(b, BaseLeitura, StringComparison.OrdinalIgnoreCase))
            throw new Exception("BaseProducaoPHC=" + b + " tem de ser igual a base de leitura (" + BaseLeitura + "): recusado.");
        if (b.IndexOf("TESTE", StringComparison.OrdinalIgnoreCase) >= 0) throw new Exception("A base de producao nao pode ser uma base de testes (" + b + ").");
        if (cfg.GetBool("EscreverTeste", false)) throw new Exception("EscreverTeste=1 e EscreverProducao=1 ao mesmo tempo: desligue a escrita de testes.");
        DateTime x = DataCorte;
    }

    static readonly string[] TABELAS = { "bo", "bo2", "bo3", "bot", "bi", "bi2", "boma" };

    SqlConnectionStringBuilder Base()
    {
        SqlConnectionStringBuilder b = new SqlConnectionStringBuilder(cfg.Get("SqlLigacao", "Data Source=.;Initial Catalog=ARPURO;Integrated Security=True"));
        string senha = cfg.GetSegredo("SqlSenha");
        if (senha != "") { b.IntegratedSecurity = false; b.UserID = cfg.Get("SqlUtilizador", "sa"); b.Password = senha; }
        b.ApplicationName = "PontePHC-Teste";
        b.ConnectTimeout = 15;
        return b;
    }
    public string BaseLeitura { get { return Base().InitialCatalog; } }
    public string BaseTeste { get { return cfg.Get("BaseTestePHC", "TESTE").Trim(); } }

    // A proteção principal: nunca escrever na base de produção.
    void Confirmar()
    {
        string t = BaseTeste;
        if (t == "" || t.IndexOf("TESTE", StringComparison.OrdinalIgnoreCase) < 0)
            throw new Exception("BaseTestePHC=" + t + " recusada: o nome da base de testes tem de conter TESTE.");
        if (string.Equals(t, BaseLeitura, StringComparison.OrdinalIgnoreCase))
            throw new Exception("BaseTestePHC e a mesma base que a de leitura (" + BaseLeitura + "): recusado.");
    }
    SqlConnection Abrir(bool teste)
    {
        SqlConnectionStringBuilder b = Base();
        if (teste && Producao)
        {
            // escrita na produção: a própria base de leitura, confirmada no servidor
            ConfirmarProducao();
            b.ApplicationName = "PontePHC-Producao";
            SqlConnection p = new SqlConnection(b.ConnectionString);
            p.Open();
            using (SqlCommand c = new SqlCommand("SELECT DB_NAME()", p))
            {
                string db = Convert.ToString(c.ExecuteScalar());
                if (!string.Equals(db, cfg.Get("BaseProducaoPHC", "").Trim(), StringComparison.OrdinalIgnoreCase)) { p.Close(); throw new Exception("Ligado a " + db + " em vez de " + cfg.Get("BaseProducaoPHC", "") + ": recusado."); }
            }
            return p;
        }
        if (teste) { Confirmar(); b.InitialCatalog = BaseTeste; }
        SqlConnection cn = new SqlConnection(b.ConnectionString);
        cn.Open();
        if (teste)
        {
            // confirma no próprio servidor em que base ficou ligado
            using (SqlCommand c = new SqlCommand("SELECT DB_NAME()", cn))
            {
                string db = Convert.ToString(c.ExecuteScalar());
                if (db.IndexOf("TESTE", StringComparison.OrdinalIgnoreCase) < 0) { cn.Close(); throw new Exception("Ligado a " + db + " em vez da base de testes: recusado."); }
            }
        }
        return cn;
    }

    // colunas que se podem gravar (sem identity, calculadas ou timestamp)
    static List<string> Colunas(SqlConnection cn, SqlTransaction tx, string tabela)
    {
        List<string> l = new List<string>();
        using (SqlCommand c = new SqlCommand(
            "SELECT c.name FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id " +
            "WHERE c.object_id = OBJECT_ID(@t) AND c.is_identity = 0 AND c.is_computed = 0 AND t.name NOT IN ('timestamp','rowversion') ORDER BY c.column_id", cn, tx))
        {
            c.Parameters.AddWithValue("@t", "dbo." + tabela);
            using (SqlDataReader r = c.ExecuteReader()) while (r.Read()) l.Add(r.GetString(0));
        }
        return l;
    }
    static List<string> Gatilhos(SqlConnection cn, string tabela)
    {
        List<string> l = new List<string>();
        using (SqlCommand c = new SqlCommand("SELECT name FROM sys.triggers WHERE parent_id = OBJECT_ID(@t)", cn))
        {
            c.Parameters.AddWithValue("@t", "dbo." + tabela);
            using (SqlDataReader r = c.ExecuteReader()) while (r.Read()) l.Add(r.GetString(0));
        }
        return l;
    }
    static long Contar(SqlConnection cn, string sql)
    {
        try { using (SqlCommand c = new SqlCommand(sql, cn)) return Convert.ToInt64(c.ExecuteScalar()); }
        catch { return -1; }
    }

    // /teste-ligacao: só leitura
    public List<string> Ligacao()
    {
        List<string> o = new List<string>();
        using (SqlConnection cn = Abrir(true))
        {
            o.Add("Base de testes: " + BaseTeste + " (leitura de producao: " + BaseLeitura + ")");
            o.Add("Clientes (cl): " + Contar(cn, "SELECT COUNT(*) FROM cl") + " · Artigos (st): " + Contar(cn, "SELECT COUNT(*) FROM st") + " · Equipamentos (ma): " + Contar(cn, "SELECT COUNT(*) FROM ma"));
            using (SqlCommand c = new SqlCommand("SELECT ndos, nmdos FROM ts ORDER BY ndos", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) o.Add("Dossier configurado: " + r["ndos"] + " " + Convert.ToString(r["nmdos"]).Trim());
            using (SqlConnection p = Abrir(false))
            {
                List<string> tp = TabelasU(p), tt = TabelasU(cn);
                List<string> falta = tp.FindAll(x => !tt.Exists(y => string.Equals(x, y, StringComparison.OrdinalIgnoreCase)));
                o.Add("Tabelas proprias (U_...) em " + BaseLeitura + ": " + tp.Count + "; em " + BaseTeste + ": " + tt.Count);
                if (falta.Count > 0) o.Add("  Faltam em " + BaseTeste + ": " + string.Join(", ", falta.ToArray()));
            }
            using (SqlCommand c = new SqlCommand("SELECT ndos, COUNT(*) n, MAX(obrano) m FROM bo GROUP BY ndos ORDER BY ndos", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) o.Add("Documentos da serie " + r["ndos"] + ": " + r["n"] + " (ultimo n.º " + r["m"] + ")");
        }
        return o;
    }

    static List<string> TabelasU(SqlConnection cn)
    {
        List<string> l = new List<string>();
        using (SqlCommand c = new SqlCommand("SELECT name FROM sys.tables WHERE name LIKE 'U[_]%' ORDER BY name", cn))
        using (SqlDataReader r = c.ExecuteReader()) while (r.Read()) l.Add(r.GetString(0));
        return l;
    }

    // /teste-ver SERIE NUMERO ANO: o documento na base de testes e o original lado a lado (só leitura)
    public List<string> Ver(int ndos, long numTeste, long numOrig, int ano)
    {
        List<string> o = new List<string>();
        string[] cab = { "bostamp", "ndos", "nmdos", "obrano", "boano", "dataobra", "fechada", "no", "estab", "nome", "tabela1", "tabela2", "tecnico", "tecnnm", "etotal", "ousrinis", "usrinis" };
        string[] lin = { "lordem", "bistamp", "bostamp", "ndos", "obrano", "ref", "design", "qtt", "qtt2", "unidade", "armazem", "epv", "ettdeb", "stns", "fechada", "dataobra", "rdata", "lobs" };
        foreach (bool teste in new bool[] { true, false })
        {
            long num = teste ? numTeste : numOrig;
            if (num <= 0) continue;
            using (SqlConnection cn = Abrir(teste))
            {
                o.Add("===== " + (teste ? BaseTeste : BaseLeitura) + " · serie " + ndos + " n.º " + num + "/" + ano);
                DataTable b = Ler(cn, "SELECT * FROM bo WHERE ndos = " + ndos + " AND obrano = " + num + " AND boano = " + ano, "@x", 0);
                if (b.Rows.Count == 0) { o.Add("(nao existe)"); continue; }
                foreach (string k in cab) if (b.Columns.Contains(k)) o.Add("  bo." + k + " = " + Convert.ToString(b.Rows[0][k]).Trim());
                DataTable l = Ler(cn, "SELECT * FROM bi WHERE bostamp = @s ORDER BY lordem", "@s", b.Rows[0]["bostamp"]);
                o.Add("  linhas (bi): " + l.Rows.Count);
                foreach (DataRow r in l.Rows)
                {
                    List<string> v = new List<string>();
                    foreach (string k in lin) if (l.Columns.Contains(k)) v.Add(k + "=" + Convert.ToString(r[k]).Trim());
                    o.Add("   - " + string.Join(" | ", v.ToArray()));
                }
                // stock e reservas de cada artigo das linhas (st = total; sa = por armazém)
                HashSet<string> refs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (DataRow r in l.Rows) { string rf = Convert.ToString(r["ref"]).Trim(); if (rf != "") refs.Add(rf); }
                foreach (string rf in refs)
                {
                    DataTable st = Ler(cn, "SELECT * FROM st WHERE ref = @r", "@r", rf);
                    List<string> v = new List<string>();
                    if (st.Rows.Count > 0) foreach (string k in new string[] { "stock", "rescli", "resfor", "qttcli", "qttfor", "stns" }) if (st.Columns.Contains(k)) v.Add(k + "=" + Convert.ToString(st.Rows[0][k]).Trim());
                    o.Add("  st " + rf + ": " + (st.Rows.Count > 0 ? string.Join(" | ", v.ToArray()) : "(nao existe)"));
                    DataTable sa = Ler(cn, "SELECT * FROM sa WHERE ref = @r ORDER BY armazem", "@r", rf);
                    foreach (DataRow r in sa.Rows)
                    {
                        List<string> w = new List<string>();
                        foreach (string k in new string[] { "armazem", "stock", "rescli", "resfor" }) if (sa.Columns.Contains(k)) w.Add(k + "=" + Convert.ToString(r[k]).Trim());
                        o.Add("     sa " + string.Join(" | ", w.ToArray()));
                    }
                }
                o.Add("  bi2: " + Contar(cn, "SELECT COUNT(*) FROM bi2 WHERE bostamp = '" + Convert.ToString(b.Rows[0]["bostamp"]).Replace("'", "") + "'") +
                      " · boma: " + Contar(cn, "SELECT COUNT(*) FROM boma WHERE bostamp = '" + Convert.ToString(b.Rows[0]["bostamp"]).Replace("'", "") + "'"));
            }
        }
        return o;
    }

    // /teste-diferencas SERIE N_TESTE ANO N_ORIGINAL: campos com valores diferentes entre o documento de teste e o original
    // (cabeçalho, bo2, cada linha pela ordem, bi2) — mostra o que o PHC muda quando grava no ecrã. Só leitura.
    public List<string> Diferencas(int ndos, long numTeste, int ano, long numOrig)
    {
        List<string> o = new List<string>();
        Dictionary<string, DataTable> t = LerDoc(true, ndos, numTeste, ano), p = LerDoc(false, ndos, numOrig, ano);
        if (t == null || p == null) { o.Add("Documento nao encontrado (" + (t == null ? BaseTeste : BaseLeitura) + ")."); return o; }
        foreach (string tab in new string[] { "bo", "bo2", "bo3", "bot", "bi", "bi2" })
        {
            DataTable a = t[tab], b = p[tab];
            int n = Math.Max(a.Rows.Count, b.Rows.Count);
            if (a.Rows.Count != b.Rows.Count) o.Add(tab + ": " + a.Rows.Count + " registos em " + BaseTeste + ", " + b.Rows.Count + " em " + BaseLeitura);
            for (int i = 0; i < Math.Min(a.Rows.Count, b.Rows.Count); i++)
            {
                List<string> d = new List<string>();
                foreach (DataColumn c in a.Columns)
                {
                    string k = c.ColumnName.ToLowerInvariant();
                    if (!b.Columns.Contains(c.ColumnName) || k.EndsWith("stamp") || k == "obrano" || k.StartsWith("usr") || k.StartsWith("ousr")) continue;
                    string va = Convert.ToString(a.Rows[i][c], CultureInfo.InvariantCulture).Trim(), vb = Convert.ToString(b.Rows[i][c.ColumnName], CultureInfo.InvariantCulture).Trim();
                    if (va != vb) d.Add(c.ColumnName + ": " + BaseTeste + "=" + va + " / " + BaseLeitura + "=" + vb);
                }
                if (d.Count > 0)
                {
                    o.Add("== " + tab + (tab == "bi" || tab == "bi2" ? " linha " + (i + 1) + (a.Columns.Contains("ref") ? " (" + Convert.ToString(a.Rows[i]["ref"]).Trim() + ")" : "") : ""));
                    foreach (string x in d) o.Add("   " + x);
                }
            }
        }
        if (o.Count == 0) o.Add("Sem diferencas (alem de stamps, numero e utilizador).");
        return o;
    }

    Dictionary<string, DataTable> LerDoc(bool teste, int ndos, long num, int ano)
    {
        using (SqlConnection cn = Abrir(teste))
        {
            DataTable bo = Ler(cn, "SELECT * FROM bo WHERE ndos = " + ndos + " AND obrano = " + num + " AND boano = " + ano, "@x", 0);
            if (bo.Rows.Count == 0) return null;
            string s = Convert.ToString(bo.Rows[0]["bostamp"]).Trim();
            Dictionary<string, DataTable> r = new Dictionary<string, DataTable>();
            r["bo"] = bo;
            r["bo2"] = Ler(cn, "SELECT * FROM bo2 WHERE bo2stamp = @s", "@s", s);
            r["bo3"] = Ler(cn, "SELECT * FROM bo3 WHERE bo3stamp = @s", "@s", s);
            r["bot"] = Ler(cn, "SELECT * FROM bot WHERE bostamp = @s", "@s", s);
            r["bi"] = Ler(cn, "SELECT * FROM bi WHERE bostamp = @s ORDER BY lordem", "@s", s);
            r["bi2"] = Ler(cn, "SELECT bi2.* FROM bi2 JOIN bi ON bi.bistamp = bi2.bi2stamp WHERE bi.bostamp = @s ORDER BY bi.lordem", "@s", s);
            return r;
        }
    }

    // /teste-preparar: cria na base de testes as tabelas próprias (U_…) e as colunas que existem na produção e lá faltam.
    // Só a estrutura (sem dados); só na base de testes; numa transação.
    public List<string> Preparar()
    {
        List<string> o = new List<string>();
        using (SqlConnection p = Abrir(false))
        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction())
        {
            try
            {
                List<string> tp = TabelasU(p);
                List<string> tt = new List<string>();
                using (SqlCommand c = new SqlCommand("SELECT name FROM sys.tables WHERE name LIKE 'U[_]%'", t, tx))
                using (SqlDataReader r = c.ExecuteReader()) while (r.Read()) tt.Add(r.GetString(0));
                foreach (string tab in tp)
                {
                    if (tt.Exists(x => string.Equals(x, tab, StringComparison.OrdinalIgnoreCase))) continue;
                    using (SqlCommand c = new SqlCommand("SELECT TOP 0 * INTO dbo.[" + tab + "] FROM [" + BaseLeitura + "].dbo.[" + tab + "]", t, tx)) c.ExecuteNonQuery();
                    o.Add("Tabela criada: " + tab);
                }
                foreach (string tab in new string[] { "bo", "bo2", "bo3", "bot", "bi", "bi2", "boma", "ma", "cl", "st", "sa" })
                {
                    DataTable cp = Ler(p, "SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, NUMERIC_PRECISION, NUMERIC_SCALE, IS_NULLABLE, COLUMN_DEFAULT FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t", "@t", tab);
                    HashSet<string> ct = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    using (SqlCommand c = new SqlCommand("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t", t, tx))
                    {
                        c.Parameters.AddWithValue("@t", tab);
                        using (SqlDataReader r = c.ExecuteReader()) while (r.Read()) ct.Add(r.GetString(0));
                    }
                    List<string> novas = new List<string>();
                    foreach (DataRow r in cp.Rows)
                    {
                        string col = Convert.ToString(r["COLUMN_NAME"]);
                        if (ct.Contains(col)) continue;
                        string tipo = Convert.ToString(r["DATA_TYPE"]).ToLowerInvariant();
                        if (tipo == "timestamp" || tipo == "rowversion") continue;
                        if (tipo.EndsWith("char") || tipo.EndsWith("binary"))
                        {
                            int n = r["CHARACTER_MAXIMUM_LENGTH"] == DBNull.Value ? 1 : Convert.ToInt32(r["CHARACTER_MAXIMUM_LENGTH"]);
                            tipo += "(" + (n < 0 ? "max" : n.ToString(CultureInfo.InvariantCulture)) + ")";
                        }
                        else if (tipo == "decimal" || tipo == "numeric") tipo += "(" + r["NUMERIC_PRECISION"] + "," + r["NUMERIC_SCALE"] + ")";
                        string def = Convert.ToString(r["COLUMN_DEFAULT"]);
                        bool nulo = Convert.ToString(r["IS_NULLABLE"]) == "YES" || def == "";
                        string sql = "ALTER TABLE dbo.[" + tab + "] ADD [" + col + "] " + tipo + (nulo ? " NULL" : " NOT NULL") + (def != "" ? " DEFAULT " + def : "");
                        using (SqlCommand c = new SqlCommand(sql, t, tx)) c.ExecuteNonQuery();
                        novas.Add(col);
                    }
                    if (novas.Count > 0) o.Add(tab + ": " + novas.Count + " colunas acrescentadas (" + string.Join(", ", novas.ToArray()) + ")");
                }
                tx.Commit();
                if (o.Count == 0) o.Add("A base de testes ja tinha todas as tabelas e colunas.");
                o.Add("So a estrutura foi criada (sem dados). Os separadores e botoes do ecra da FO no PHC continuam a ser configuracao do PHC.");
            }
            catch { tx.Rollback(); throw; }
        }
        return o;
    }

    // /teste-gatilhos: o que fazem os gatilhos das tabelas dos dossiers e do stock na base de testes (só leitura)
    public List<string> GatilhosTexto()
    {
        List<string> o = new List<string>();
        using (SqlConnection cn = Abrir(true))
        using (SqlCommand c = new SqlCommand("SELECT OBJECT_NAME(parent_id) AS tabela, name, OBJECT_DEFINITION(object_id) AS def FROM sys.triggers " +
            "WHERE OBJECT_NAME(parent_id) IN ('bo','bo2','bo3','bi','bi2','boma','st','sa','sl','ma') ORDER BY 1, 2", cn))
        using (SqlDataReader r = c.ExecuteReader())
            while (r.Read())
            {
                o.Add("===== " + r["tabela"] + " · " + r["name"]);
                o.Add(r["def"] == DBNull.Value ? "(texto cifrado ou sem permissao)" : Convert.ToString(r["def"]));
            }
        return o;
    }

    // /teste-apagar SERIE NUMERO ANO: apaga um documento de teste (só na base de testes)
    public List<string> Apagar(int ndos, long num, int ano)
    {
        List<string> o = new List<string>();
        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction())
        {
            try
            {
                string s;
                using (SqlCommand c = new SqlCommand("SELECT bostamp FROM bo WHERE ndos = @n AND obrano = @o AND boano = @a", t, tx))
                {
                    c.Parameters.AddWithValue("@n", ndos); c.Parameters.AddWithValue("@o", num); c.Parameters.AddWithValue("@a", ano);
                    s = Convert.ToString(c.ExecuteScalar());
                }
                if (string.IsNullOrEmpty(s)) throw new Exception("Nao existe na base de testes.");
                // as reservas das linhas são desfeitas pelo próprio PHC ao apagar as linhas
                int n = 0;
                foreach (string sql in new string[] {
                    "DELETE FROM boma WHERE bostamp = @s", "DELETE FROM bi2 WHERE bi2stamp IN (SELECT bistamp FROM bi WHERE bostamp = @s)", "DELETE FROM bi WHERE bostamp = @s",
                    "DELETE FROM bot WHERE bostamp = @s", "DELETE FROM bo3 WHERE bo3stamp = @s", "DELETE FROM bo2 WHERE bo2stamp = @s", "DELETE FROM bo WHERE bostamp = @s",
                    // linhas órfãs de cópias anteriores (sem cabeçalho) — só na base de testes
                    "DELETE FROM boma WHERE bostamp NOT IN (SELECT bostamp FROM bo)", "DELETE FROM bi2 WHERE bi2stamp NOT IN (SELECT bistamp FROM bi) OR bostamp NOT IN (SELECT bostamp FROM bo)",
                    "DELETE FROM bi WHERE bostamp NOT IN (SELECT bostamp FROM bo)", "DELETE FROM bot WHERE bostamp NOT IN (SELECT bostamp FROM bo)" })
                    using (SqlCommand c = new SqlCommand(sql, t, tx)) { c.Parameters.AddWithValue("@s", s); n += c.ExecuteNonQuery(); }
                tx.Commit();
                o.Add("Apagado da base " + BaseTeste + ": serie " + ndos + " n.º " + num + "/" + ano + " (" + n + " registos).");
            }
            catch { tx.Rollback(); throw; }
        }
        return o;
    }

    // /teste-comparar: diferenças de colunas e gatilhos entre a produção e a base de testes (só leitura)
    public List<string> Comparar()
    {
        List<string> o = new List<string>();
        using (SqlConnection p = Abrir(false))
        using (SqlConnection t = Abrir(true))
            foreach (string tab in new string[] { "bo", "bo2", "bo3", "bot", "bi", "bi2", "boma", "ma", "cl", "st", "sa" })
            {
                List<string> cp = Colunas(p, null, tab), ct = Colunas(t, null, tab);
                List<string> soP = cp.FindAll(x => !ct.Exists(y => string.Equals(x, y, StringComparison.OrdinalIgnoreCase)));
                List<string> soT = ct.FindAll(x => !cp.Exists(y => string.Equals(x, y, StringComparison.OrdinalIgnoreCase)));
                o.Add(tab + ": " + cp.Count + " colunas em " + BaseLeitura + ", " + ct.Count + " em " + BaseTeste +
                    (soP.Count > 0 ? " · so em producao: " + string.Join(", ", soP.ToArray()) : "") + (soT.Count > 0 ? " · so em teste: " + string.Join(", ", soT.ToArray()) : "") +
                    " · gatilhos producao: " + string.Join(", ", Gatilhos(p, tab).ToArray()) + " · teste: " + string.Join(", ", Gatilhos(t, tab).ToArray()));
            }
        return o;
    }

    static readonly Random rnd = new Random();
    // stamp no formato do PHC (25 caracteres)
    static string NovoStamp()
    {
        const string a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        StringBuilder sb = new StringBuilder("PTE" + DateTime.Now.ToString("yyMMddHHmmssfff", CultureInfo.InvariantCulture));
        lock (rnd) while (sb.Length < 25) sb.Append(a[rnd.Next(a.Length)]);
        return sb.ToString();
    }

    static DataTable Ler(SqlConnection cn, string sql, string p, object v)
    {
        DataTable d = new DataTable();
        using (SqlCommand c = new SqlCommand(sql, cn))
        {
            c.Parameters.AddWithValue(p, v);
            using (SqlDataAdapter a = new SqlDataAdapter(c)) a.Fill(d);
        }
        return d;
    }

    // /fo-modelo SERIE: só leitura na base de produção. Analisa os documentos recentes da série (cabeçalho, linhas de
    // material, de serviço e sem referência, bo2, bo3, bot, bi2, boma) e diz, coluna a coluna, o que é sempre igual
    // (copia-se do modelo), o que varia (tem de vir da plataforma) e o que está sempre vazio. Base para a escrita da Fase 5.
    public List<string> Modelo(int ndos, int quantos)
    {
        List<string> o = new List<string>();
        using (SqlConnection p = Abrir(false))
        {
            string bos = "SELECT TOP " + quantos + " bostamp FROM bo WHERE ndos = " + ndos + " ORDER BY boano DESC, obrano DESC";
            o.Add("Modelo da serie " + ndos + " em " + BaseLeitura + " (ultimos " + quantos + " documentos). Nada e alterado.");
            Analisar(p, o, "bo", "SELECT * FROM bo WHERE bostamp IN (" + bos + ")");
            Analisar(p, o, "bo2", "SELECT * FROM bo2 WHERE bo2stamp IN (" + bos + ")");
            Analisar(p, o, "bo3", "SELECT * FROM bo3 WHERE bo3stamp IN (" + bos + ")");
            Analisar(p, o, "bot", "SELECT * FROM bot WHERE bostamp IN (" + bos + ")");
            string li = "SELECT TOP 400 * FROM bi WHERE bostamp IN (" + bos + ") AND ";
            long nw = Contar(p, "SELECT COUNT(*) FROM bi WHERE bostamp IN (" + bos + ") AND bistamp LIKE 'NW%'");
            string so = nw >= 20 ? " AND bistamp LIKE 'NW%'" : "";
            o.Add("");
            o.Add("Linhas: " + (nw >= 20 ? "so as feitas pela NetWorker (" + nw + ")" : "todas (poucas da NetWorker: " + nw + ")"));
            Analisar(p, o, "bi material", li + "stns = 0 AND ref <> ''" + so + " ORDER BY obrano DESC");
            Analisar(p, o, "bi servico", li + "stns = 1 AND ref <> ''" + so + " ORDER BY obrano DESC");
            Analisar(p, o, "bi sem referencia", li + "ref = ''" + " ORDER BY obrano DESC");
            Analisar(p, o, "bi2", "SELECT TOP 400 * FROM bi2 WHERE bi2stamp IN (SELECT bistamp FROM bi WHERE bostamp IN (" + bos + "))");
            Analisar(p, o, "boma", "SELECT TOP 400 * FROM boma WHERE bostamp IN (" + bos + ")");
            if (ndos == 115)
            {
                // Registo de Material AC: movimentos de stock, referências criadas (RMACaa-n-l), stock por armazém e equipamentos (MA)
                string bis = "SELECT bistamp FROM bi WHERE bostamp IN (" + bos + ")";
                Analisar(p, o, "sl (movimentos de stock das linhas)", "SELECT TOP 400 * FROM sl WHERE bistamp IN (" + bis + ")");
                Analisar(p, o, "st (referencias RMAC criadas)", "SELECT TOP 300 * FROM st WHERE ref LIKE 'RMAC[0-9][0-9]-%' ORDER BY ousrdata DESC");
                Analisar(p, o, "sa (stock das referencias RMAC)", "SELECT TOP 300 * FROM sa WHERE ref IN (SELECT TOP 300 ref FROM st WHERE ref LIKE 'RMAC[0-9][0-9]-%' ORDER BY ousrdata DESC)");
                Analisar(p, o, "ma (equipamentos com n.º de serie das linhas)", "SELECT TOP 300 * FROM ma WHERE ref IN (SELECT ref FROM bi WHERE bostamp IN (" + bos + ")) ORDER BY ousrdata DESC");
                Analisar(p, o, "fl (fornecedores dos registos)", "SELECT TOP 100 * FROM fl WHERE no IN (SELECT no FROM bo WHERE bostamp IN (" + bos + "))");
            }
        }
        return o;
    }

    static string Texto(object v)
    {
        if (v == null || v is DBNull) return "";
        if (v is DateTime) { DateTime d = (DateTime)v; return d.Year <= 1900 ? "" : (d.TimeOfDay.Ticks == 0 ? d.ToString("yyyy-MM-dd") : d.ToString("yyyy-MM-dd HH:mm:ss")); }
        if (v is bool) return (bool)v ? "1" : "";
        if (v is decimal || v is double || v is float || v is int || v is long || v is short || v is byte)
        {
            decimal n = Convert.ToDecimal(v);
            return n == 0 ? "" : n.ToString("0.######", CultureInfo.InvariantCulture);
        }
        if (v is byte[]) return ((byte[])v).Length == 0 ? "" : "(binario)";
        string s = Convert.ToString(v).Trim().Replace("\r", " ").Replace("\n", " ");
        return s.Length > 60 ? s.Substring(0, 60) + "…" : s;
    }

    static void Analisar(SqlConnection cn, List<string> o, string titulo, string sql)
    {
        DataTable d = new DataTable();
        try
        {
            using (SqlCommand c = new SqlCommand(sql, cn))
            {
                c.CommandTimeout = 180;
                using (SqlDataAdapter a = new SqlDataAdapter(c)) a.Fill(d);
            }
        }
        catch (Exception e) { o.Add(""); o.Add("== " + titulo + ": erro " + e.Message); return; }
        o.Add("");
        o.Add("== " + titulo + " (" + d.Rows.Count + " registos)");
        if (d.Rows.Count == 0) return;
        List<string> vazias = new List<string>(), constantes = new List<string>(), variam = new List<string>();
        foreach (DataColumn dc in d.Columns)
        {
            Dictionary<string, int> freq = new Dictionary<string, int>();
            int cheios = 0;
            foreach (DataRow r in d.Rows)
            {
                string t = Texto(r[dc]);
                if (t != "") cheios++;
                int n; freq.TryGetValue(t, out n); freq[t] = n + 1;
            }
            string col = dc.ColumnName.ToLowerInvariant();
            if (cheios == 0) { vazias.Add(col); continue; }
            if (freq.Count == 1) { constantes.Add("  = " + col + " = " + new List<string>(freq.Keys)[0]); continue; }
            List<KeyValuePair<string, int>> l = new List<KeyValuePair<string, int>>(freq);
            l.Sort((x, y) => y.Value.CompareTo(x.Value));
            List<string> ex = new List<string>();
            for (int i = 0; i < l.Count && ex.Count < 3; i++) ex.Add((l[i].Key == "" ? "(vazio)" : l[i].Key) + " ×" + l[i].Value);
            variam.Add("  ~ " + col + ": " + freq.Count + " valores, preenchido " + cheios + "/" + d.Rows.Count + " · " + string.Join(" | ", ex.ToArray()));
        }
        o.Add("Sempre iguais (" + constantes.Count + "):"); o.AddRange(constantes);
        o.Add("Variam (" + variam.Count + "):"); o.AddRange(variam);
        o.Add("Sempre vazias/zero (" + vazias.Count + "): " + string.Join(", ", vazias.ToArray()));
    }

    // /teste-clonar SERIE NUMERO [ANO]: copia um documento real (de producao) para a base de testes, com novos stamps e
    // o numero seguinte da serie, para confirmar que o PHC abre e trata bem um documento gravado por programa.
    public List<string> Clonar(int ndos, long obrano, int ano)
    {
        List<string> o = new List<string>();
        Dictionary<string, DataTable> orig = new Dictionary<string, DataTable>();
        string oldBo;
        using (SqlConnection p = Abrir(false))
        {
            DataTable bo = Ler(p, "SELECT * FROM bo WHERE ndos = " + ndos + " AND obrano = " + obrano + (ano > 0 ? " AND boano = " + ano : "") + " ORDER BY boano DESC", "@x", 0);
            if (bo.Rows.Count == 0) throw new Exception("Nao encontrei o documento " + ndos + " n.º " + obrano + " em " + BaseLeitura + ".");
            while (bo.Rows.Count > 1) bo.Rows.RemoveAt(1);
            oldBo = Convert.ToString(bo.Rows[0]["bostamp"]).Trim();
            orig["bo"] = bo;
            orig["bo2"] = Ler(p, "SELECT * FROM bo2 WHERE bo2stamp = @s", "@s", oldBo);
            orig["bo3"] = Ler(p, "SELECT * FROM bo3 WHERE bo3stamp = @s", "@s", oldBo);
            orig["bot"] = Ler(p, "SELECT * FROM bot WHERE bostamp = @s", "@s", oldBo);
            orig["bi"] = Ler(p, "SELECT * FROM bi WHERE bostamp = @s ORDER BY lordem", "@s", oldBo);
            orig["bi2"] = Ler(p, "SELECT * FROM bi2 WHERE bi2stamp IN (SELECT bistamp FROM bi WHERE bostamp = @s)", "@s", oldBo);
            orig["boma"] = Ler(p, "SELECT * FROM boma WHERE bostamp = @s", "@s", oldBo);
        }
        DataRow cab = orig["bo"].Rows[0];
        int boano = Convert.ToInt32(cab["boano"]);
        string newBo = NovoStamp();
        Dictionary<string, string> mapa = new Dictionary<string, string>(StringComparer.Ordinal);
        mapa[oldBo] = newBo;
        // os stamps vêm com espaços à direita (char/varchar diferentes entre tabelas): comparar sempre sem eles
        foreach (DataRow r in orig["bi"].Rows) mapa[Convert.ToString(r["bistamp"]).Trim()] = NovoStamp();

        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction(IsolationLevel.Serializable))
        {
            try
            {
                long novo;
                using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(obrano), 0) + 1 FROM bo WITH (UPDLOCK, HOLDLOCK) WHERE ndos = @n AND boano = @a", t, tx))
                {
                    c.Parameters.AddWithValue("@n", ndos); c.Parameters.AddWithValue("@a", boano);
                    novo = Convert.ToInt64(c.ExecuteScalar());
                }
                // dados mestre que faltam na base de testes (vazia): o cliente e os artigos das linhas
                int nCl = CopiarMestre(t, tx, "cl", "no = @a AND estab = @b", cab["no"], cab["estab"]);
                int nSt = 0;
                foreach (DataRow r in orig["bi"].Rows)
                {
                    string refa = Convert.ToString(r["ref"]).Trim();
                    if (refa == "") continue;
                    nSt += CopiarMestre(t, tx, "st", "ref = @a", refa, null);
                    // stock desse artigo no armazém da linha (para as reservas se comportarem como na produção)
                    if (r.Table.Columns.Contains("armazem")) CopiarMestre(t, tx, "sa", "ref = @a AND armazem = @b", refa, r["armazem"]);
                }
                string agora = DateTime.Now.ToString("HH:mm:ss", CultureInfo.InvariantCulture);
                int linhas = 0;
                foreach (string tab in TABELAS)
                {
                    List<string> cols = Colunas(t, tx, tab);
                    foreach (DataRow r in orig[tab].Rows)
                    {
                        Dictionary<string, object> v = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
                        foreach (DataColumn dc in orig[tab].Columns)
                        {
                            if (!cols.Exists(x => string.Equals(x, dc.ColumnName, StringComparison.OrdinalIgnoreCase))) continue;
                            object val = r[dc];
                            string nome = dc.ColumnName.ToLowerInvariant();
                            if (nome.EndsWith("stamp") && val is string)
                            {
                                string sv = ((string)val).Trim(), nv;
                                if (mapa.TryGetValue(sv, out nv)) val = nv;
                                else if (nome == tab + "stamp") val = NovoStamp();   // chave própria (botstamp, bomastamp…)
                                else if (nome == "bostamp" || nome == "bistamp" || nome == tab + "stamp")
                                    throw new Exception("Ligacao " + tab + "." + nome + " = " + sv + " nao corresponde ao documento: copia cancelada.");
                            }
                            else if (nome == "obrano" && Convert.ToInt64(val) == obrano) val = novo;
                            else if (nome == "atcodeid") val = "";                     // nunca levar o código AT da guia original
                            else if (nome == "usrdata" || nome == "ousrdata") val = DateTime.Today;
                            else if (nome == "usrhora" || nome == "ousrhora") val = agora;
                            else if (nome == "usrinis" || nome == "ousrinis") val = "PONTE";
                            v[dc.ColumnName] = val;
                        }
                        Inserir(t, tx, tab, v);
                        linhas++;
                    }
                }
                // tabelas próprias (U_…, ex.: tempos e valores da NetWorker) ligadas ao documento pelo bostamp
                int nU = 0;
                List<string> tabsU;
                using (SqlConnection p = Abrir(false)) tabsU = TabelasU(p);
                foreach (string tab in tabsU)
                {
                    List<string> cols = Colunas(t, tx, tab);
                    if (cols.Count == 0 || !cols.Exists(x => string.Equals(x, "bostamp", StringComparison.OrdinalIgnoreCase))) continue;
                    DataTable d;
                    using (SqlConnection p = Abrir(false)) d = Ler(p, "SELECT * FROM [" + tab + "] WHERE bostamp = @s", "@s", oldBo);
                    foreach (DataRow r in d.Rows)
                    {
                        Dictionary<string, object> v = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
                        foreach (DataColumn dc in d.Columns)
                        {
                            if (!cols.Exists(x => string.Equals(x, dc.ColumnName, StringComparison.OrdinalIgnoreCase))) continue;
                            object val = r[dc];
                            string nome = dc.ColumnName.ToLowerInvariant();
                            if (nome.EndsWith("stamp") && val is string)
                            {
                                string sv = ((string)val).Trim(), nv;
                                if (mapa.TryGetValue(sv, out nv)) val = nv;
                                else if (nome == tab.ToLowerInvariant() + "stamp") val = NovoStamp();
                            }
                            else if (nome == "obrano" && Convert.ToInt64(val) == obrano) val = novo;
                            v[dc.ColumnName] = val;
                        }
                        Inserir(t, tx, "[" + tab + "]", v);
                        nU++;
                    }
                }
                tx.Commit();
                if (nU > 0) o.Add(nU + " registos das tabelas proprias (U_…) copiados (ex.: tempos da NetWorker).");
                o.Add("Criado em " + BaseTeste + ": " + Convert.ToString(cab["nmdos"]).Trim() + " n.º " + novo + "/" + boano + " (copia do n.º " + obrano + " de " + BaseLeitura + ")");
                o.Add("bostamp " + newBo + " · " + orig["bi"].Rows.Count + " linhas · " + orig["boma"].Rows.Count + " n.º de serie (boma) · " + linhas + " registos gravados");
                o.Add("Copiados para a base de testes: " + nCl + " cliente(s), " + nSt + " artigo(s).");
                o.Add("Abra no PHC (empresa " + BaseTeste + ", utilizador sa) e confirme que o documento abre, grava e imprime normalmente.");
            }
            catch { tx.Rollback(); throw; }
        }
        return o;
    }

    // copia um registo de cl/st da producao para a base de testes, se lá não existir (mesmo servidor)
    int CopiarMestre(SqlConnection t, SqlTransaction tx, string tab, string onde, object a, object b)
    {
        using (SqlCommand c = new SqlCommand("SELECT COUNT(*) FROM " + tab + " WHERE " + onde, t, tx))
        {
            c.Parameters.AddWithValue("@a", a); if (b != null) c.Parameters.AddWithValue("@b", b);
            if (Convert.ToInt32(c.ExecuteScalar()) > 0) return 0;
        }
        List<string> cols = Colunas(t, tx, tab);
        List<string> origem;
        using (SqlConnection p = Abrir(false)) origem = Colunas(p, null, tab);
        List<string> comuns = cols.FindAll(x => origem.Exists(y => string.Equals(x, y, StringComparison.OrdinalIgnoreCase)));
        string lista = "[" + string.Join("],[", comuns.ToArray()) + "]";
        using (SqlCommand c = new SqlCommand("INSERT INTO " + tab + " (" + lista + ") SELECT " + lista + " FROM [" + BaseLeitura + "].dbo." + tab + " WHERE " + onde, t, tx))
        {
            c.Parameters.AddWithValue("@a", a); if (b != null) c.Parameters.AddWithValue("@b", b);
            return c.ExecuteNonQuery();
        }
    }

    static void Inserir(SqlConnection t, SqlTransaction tx, string tab, Dictionary<string, object> v)
    {
        List<string> cols = new List<string>(v.Keys);
        StringBuilder sql = new StringBuilder("INSERT INTO " + tab + " ([" + string.Join("],[", cols.ToArray()) + "]) VALUES (");
        for (int i = 0; i < cols.Count; i++) sql.Append(i == 0 ? "" : ",").Append("@p" + i);
        sql.Append(")");
        using (SqlCommand c = new SqlCommand(sql.ToString(), t, tx))
        {
            for (int i = 0; i < cols.Count; i++) c.Parameters.AddWithValue("@p" + i, v[cols[i]] ?? DBNull.Value);
            c.ExecuteNonQuery();
        }
    }
}

// ---------------------------------------------------------------- Fase 5: escrever na base TESTE a partir da plataforma
// Folhas de Obra (114) e Guias de Transporte AC (111) gravadas ao estilo da NetWorker (o formato que o PHC já fatura),
// com as reservas como o PHC (bi.rescli = 1; o PHC atualiza st.qttcli / sa.rescli sozinho). Mapeamento a partir de /fo-modelo (2026-12-05).
// Só escreve na base de testes (Confirmar + DB_NAME()); dados mestre (cl, st, sa) lidos da produção e copiados se faltarem.
partial class EscritaTeste
{
    const decimal PTE = 200.482m;

    // ---- valores do Firestore (REST) em tipos simples
    internal static object FS(object v)
    {
        Dictionary<string, object> d = v as Dictionary<string, object>;
        if (d == null) return null;
        foreach (KeyValuePair<string, object> kv in d)
        {
            switch (kv.Key)
            {
                case "stringValue": return Convert.ToString(kv.Value, CultureInfo.InvariantCulture);
                case "integerValue":
                case "doubleValue":
                    try { return Convert.ToDecimal(kv.Value, CultureInfo.InvariantCulture); } catch { return 0m; }
                case "booleanValue": return kv.Value is bool ? (bool)kv.Value : Convert.ToString(kv.Value) == "true";
                case "timestampValue":
                    return DateTime.Parse(Convert.ToString(kv.Value, CultureInfo.InvariantCulture), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind).ToLocalTime();
                case "mapValue":
                    {
                        Dictionary<string, object> m = new Dictionary<string, object>();
                        Dictionary<string, object> mv = kv.Value as Dictionary<string, object>;
                        object f;
                        if (mv != null && mv.TryGetValue("fields", out f) && f is Dictionary<string, object>)
                            foreach (KeyValuePair<string, object> x in (Dictionary<string, object>)f) m[x.Key] = FS(x.Value);
                        return m;
                    }
                case "arrayValue":
                    {
                        List<object> l = new List<object>();
                        Dictionary<string, object> av = kv.Value as Dictionary<string, object>;
                        object vs;
                        if (av != null && av.TryGetValue("values", out vs) && vs is List<object>)
                            foreach (object x in (List<object>)vs) l.Add(FS(x));
                        return l;
                    }
                default: return null;
            }
        }
        return null;
    }
    static Dictionary<string, object> LerDoc(Firestore fs, string col, string id)
    {
        Dictionary<string, Dictionary<string, object>> r = fs.LerVarios(col, new List<string> { id });
        if (!r.ContainsKey(id)) throw new Exception("Nao encontrei " + col + "/" + id + " no Firebase.");
        Dictionary<string, object> m = new Dictionary<string, object>();
        foreach (KeyValuePair<string, object> kv in r[id]) m[kv.Key] = FS(kv.Value);
        return m;
    }
    static string S(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture).Trim() : ""; }
    static decimal N(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v is decimal ? (decimal)v : 0m; }
    static DateTime? D(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) && v is DateTime ? (DateTime?)(DateTime)v : null; }
    static List<Dictionary<string, object>> L(Dictionary<string, object> d, string k)
    {
        List<Dictionary<string, object>> r = new List<Dictionary<string, object>>();
        object v;
        if (d != null && d.TryGetValue(k, out v) && v is List<object>)
            foreach (object x in (List<object>)v) if (x is Dictionary<string, object>) r.Add((Dictionary<string, object>)x);
        return r;
    }
    static List<string> Textos(Dictionary<string, object> d, string k)
    {
        List<string> r = new List<string>();
        object v;
        if (d != null && d.TryGetValue(k, out v) && v is List<object>)
            foreach (object x in (List<object>)v) if (x != null && Convert.ToString(x).Trim() != "") r.Add(Convert.ToString(x).Trim());
        return r;
    }

    // ---- cliente da plataforma: phc-<no> ou phc-<no>-<estab>
    static void Cliente(string clienteId, out long no, out int estab)
    {
        no = 0; estab = 0;
        if (!clienteId.StartsWith("phc-")) throw new Exception("O cliente da plataforma (" + clienteId + ") nao existe no PHC: crie-o no PHC primeiro.");
        string[] p = clienteId.Substring(4).Split('-');
        no = long.Parse(p[0], CultureInfo.InvariantCulture);
        if (p.Length > 1) estab = int.Parse(p[1], CultureInfo.InvariantCulture);
    }

    // ---- colunas com tipo e tamanho (para cortar textos ao tamanho do campo)
    Dictionary<string, Dictionary<string, int>> tamanhos = new Dictionary<string, Dictionary<string, int>>(StringComparer.OrdinalIgnoreCase);
    Dictionary<string, int> Tamanhos(SqlConnection t, SqlTransaction tx, string tab)
    {
        Dictionary<string, int> r;
        if (tamanhos.TryGetValue(tab, out r)) return r;
        r = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        using (SqlCommand c = new SqlCommand(
            "SELECT c.name, t.name AS tipo, c.max_length FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id " +
            "WHERE c.object_id = OBJECT_ID(@t) AND c.is_identity = 0 AND c.is_computed = 0 AND t.name NOT IN ('timestamp','rowversion')", t, tx))
        {
            c.Parameters.AddWithValue("@t", "dbo." + tab);
            using (SqlDataReader x = c.ExecuteReader())
                while (x.Read())
                {
                    string tipo = x.GetString(1);
                    int max = Convert.ToInt32(x[2]);
                    if (tipo == "nchar" || tipo == "nvarchar") max = max < 0 ? -1 : max / 2;
                    else if (tipo != "char" && tipo != "varchar") max = -1;
                    r[x.GetString(0)] = max;
                }
        }
        tamanhos[tab] = r;
        return r;
    }
    // grava só as colunas que existem nesta base; textos cortados ao tamanho; devolve as colunas ignoradas
    List<string> Gravar(SqlConnection t, SqlTransaction tx, string tab, Dictionary<string, object> v)
    {
        Dictionary<string, int> cols = Tamanhos(t, tx, tab);
        Dictionary<string, object> ok = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        List<string> fora = new List<string>();
        foreach (KeyValuePair<string, object> kv in v)
        {
            int max;
            if (!cols.TryGetValue(kv.Key, out max)) { fora.Add(tab + "." + kv.Key); continue; }
            object val = kv.Value;
            if (val is string && max > 0 && ((string)val).Length > max) val = ((string)val).Substring(0, max);
            ok[kv.Key] = val;
        }
        Inserir(t, tx, tab, ok);
        return fora;
    }

    static string Hora(DateTime d) { return d.ToString("HH:mm:ss", CultureInfo.InvariantCulture); }
    static string HoraMin(DateTime d) { return d.ToString("HH:mm", CultureInfo.InvariantCulture); }

    // técnico da plataforma («Paulo Duarte») → tabela2 do PHC («Duarte, Paulo»)
    static string TecnicoPHC(string nome)
    {
        string[] p = nome.Trim().Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        if (p.Length < 2) return nome.Trim();
        return p[p.Length - 1] + ", " + p[0];
    }
    static string TipoPHC(string tipo)
    {
        if (tipo == "AT") return "Assistência Técnica";
        return tipo;   // Manutenção, Instalação
    }
    // estado da plataforma → prefixo do tabela1 do PHC (o texto exato vem dos valores já usados na série)
    static string PrefixoEstado(string estado, string motivo)
    {
        switch (estado)
        {
            case "Em curso": return "3";
            case "Pendente": return motivo == "Peças" ? "4.1" : "4.2";
            case "Concluída": case "Revista": return "5-";
            case "Aguarda NE": return "5.1";
            default: return "1";
        }
    }

    class Artigo { public string Ref = "", Design = "", Unidade = ""; public decimal Pvp; public bool Servico; public bool Existe; }
    Artigo LerArtigo(SqlConnection p, string refa)
    {
        Artigo a = new Artigo { Ref = refa };
        using (SqlCommand c = new SqlCommand("SELECT TOP 1 design, unidade, epv1, stns FROM st WITH (NOLOCK) WHERE ref = @r", p))
        {
            c.Parameters.AddWithValue("@r", refa);
            using (SqlDataReader r = c.ExecuteReader())
                if (r.Read())
                {
                    a.Existe = true; a.Design = Convert.ToString(r["design"]).Trim(); a.Unidade = Convert.ToString(r["unidade"]).Trim();
                    a.Pvp = r["epv1"] is DBNull ? 0m : Convert.ToDecimal(r["epv1"]); a.Servico = r["stns"] is bool && (bool)r["stns"];
                }
        }
        return a;
    }

    class LinhaNova
    {
        public string Ref = "", Design = "", Unidade = "";
        public decimal Qtd, Preco;
        public bool Servico;
        public int Armazem = 99;
        public DateTime Quando;
        public List<string> Series = new List<string>();
        public string GuiaBi = "", GuiaBo = "";   // linha da guia 111 de onde veio o material
        public decimal Total { get { return Math.Round(Qtd * Preco, 2); } }
    }

    // linhas de serviço a partir dos tempos e da tabela de preço/hora (igual ao calcularMO da plataforma), como no PHC:
    // tempos do mesmo dia com o mesmo horário (das/às) são UMA equipa (os registos de cada pessoa juntam-se; preço da composição).
    // Total de horas da FO no dia (horas de relógio; equipas em simultâneo contam uma vez): até 1 h → todas ao A_hora (+20 %);
    // até 2 h → todas ao A_hora1 (+10 %); mais de 2 h → todas ao Preco_hora. Uma linha por equipa (ST1 uma pessoa, ST2 equipa;
    // ST3/ST4 para 3/4+ pessoas se existirem no PHC); sem linha de deslocação; fim de semana numa linha STFDS (+100 % do dia).
    static decimal Sobrepor(decimal a, decimal b, decimal c, decimal d) { return Math.Max(0, Math.Min(b, d) - Math.Max(a, c)); }
    static decimal? Minutos(string x)
    {
        Match m = Regex.Match(x ?? "", @"^(\d{1,2}):(\d{2})");
        if (!m.Success) return null;
        return int.Parse(m.Groups[1].Value) * 60 + int.Parse(m.Groups[2].Value);
    }
    internal class GrupoTempo
    {
        public int Registos;
        public DateTime Dia; public decimal Horas; public decimal? Ini, Fim; public decimal Tec, Aj, Ap; public decimal Preco; public bool SemPreco;
        public Dictionary<string, string> Pessoas = new Dictionary<string, string>();
    }
    internal static List<GrupoTempo> GruposTempos(List<Dictionary<string, object>> tempos)
    {
        Dictionary<string, GrupoTempo> g = new Dictionary<string, GrupoTempo>();
        List<string> ordem = new List<string>();
        int i = 0;
        foreach (Dictionary<string, object> t in tempos)
        {
            i++;
            decimal h = N(t, "horas");
            if (h <= 0) continue;
            DateTime dia = (D(t, "data") ?? DateTime.Today).Date;
            decimal? ini = Minutos(S(t, "inicio")), fim = Minutos(S(t, "fim"));
            string k = ini.HasValue && fim.HasValue ? dia.ToString("yyyy-MM-dd") + "|" + S(t, "inicio") + "|" + S(t, "fim") : dia.ToString("yyyy-MM-dd") + "|#" + i;
            GrupoTempo x;
            if (!g.TryGetValue(k, out x)) { x = new GrupoTempo { Dia = dia, Horas = h, Ini = ini, Fim = fim }; g[k] = x; ordem.Add(k); }
            x.Registos++;
            List<Dictionary<string, object>> eq = L(t, "equipa");
            if (eq.Count > 0)
            {
                foreach (Dictionary<string, object> pp in eq)
                {
                    string id = S(pp, "id"); if (id == "") id = S(pp, "nome");
                    if (!x.Pessoas.ContainsKey(id)) x.Pessoas[id] = S(pp, "funcao");
                }
            }
            else { x.Tec += Math.Max(N(t, "tecnicos"), 1); x.Aj += N(t, "ajudantes"); x.Ap += N(t, "aprendizes"); }
        }
        List<GrupoTempo> r = new List<GrupoTempo>();
        foreach (string k in ordem)
        {
            GrupoTempo x = g[k];
            foreach (string f in x.Pessoas.Values) { if (f == "Técnico") x.Tec++; else if (f == "Ajudante") x.Aj++; else if (f == "Aprendiz") x.Ap++; }
            if (x.Tec + x.Aj + x.Ap == 0) x.Tec = 1;
            r.Add(x);
        }
        r.Sort((a, b) => a.Dia != b.Dia ? a.Dia.CompareTo(b.Dia) : (a.Ini ?? 9999m).CompareTo(b.Ini ?? 9999m));
        return r;
    }

    static decimal HorasDoDia(List<GrupoTempo> gs)
    {
        List<decimal[]> com = new List<decimal[]>();
        decimal sem = 0;
        foreach (GrupoTempo x in gs)
        {
            if (x.Ini.HasValue && x.Fim.HasValue) com.Add(new[] { x.Ini.Value, x.Fim.Value > x.Ini.Value ? x.Fim.Value : x.Ini.Value + x.Horas * 60 });
            else sem += x.Horas;
        }
        com.Sort((a, b) => a[0].CompareTo(b[0]));
        decimal min = 0, ate = -1;
        foreach (decimal[] iv in com)
        {
            if (iv[0] > ate) { min += iv[1] - iv[0]; ate = iv[1]; }
            else if (iv[1] > ate) { min += iv[1] - ate; ate = iv[1]; }
        }
        return min / 60m + sem;
    }

    List<LinhaNova> LinhasServico(SqlConnection p, Dictionary<string, object> folha, Dictionary<string, object> tabela, List<string> avisos)
    {
        List<LinhaNova> r = new List<LinhaNova>();
        string tipo = S(folha, "tipo");
        string[] tipos = tipo == "Manutenção" ? new[] { "Manutenção" }
            : tipo == "Instalação" ? new[] { "Instalação", "AT/Instalação", "Assistência Técnica" } : new[] { "Assistência Técnica", "AT/Instalação" };
        List<Dictionary<string, object>> linhas = L(tabela, "linhas");
        decimal a1 = tabela != null && tabela.ContainsKey("primeiraHora") ? N(tabela, "primeiraHora") : 20m;
        decimal a2 = tabela != null && tabela.ContainsKey("segundaHora") ? N(tabela, "segundaHora") : 10m;
        decimal fds = tabela != null && tabela.ContainsKey("fimDeSemana") ? N(tabela, "fimDeSemana") : 100m;
        string r1 = cfg.Get("RefServico1", "ST1"), r2 = cfg.Get("RefServicoEquipa", "ST2"), r3 = cfg.Get("RefServico3", "ST3"), r4 = cfg.Get("RefServico4", "ST4"), rf = cfg.Get("RefFimDeSemana", "STFDS"), rd = cfg.Get("RefSuplemento", "STDESL");
        Artigo st1 = LerArtigo(p, r1), st2 = LerArtigo(p, r2), st3 = LerArtigo(p, r3), st4 = LerArtigo(p, r4), sf = LerArtigo(p, rf), sd = LerArtigo(p, rd);
        List<GrupoTempo> grupos = GruposTempos(L(folha, "tempos"));
        List<DateTime> dias = new List<DateTime>();
        Dictionary<DateTime, List<GrupoTempo>> porDia = new Dictionary<DateTime, List<GrupoTempo>>();
        foreach (GrupoTempo x in grupos) { if (!porDia.ContainsKey(x.Dia)) { porDia[x.Dia] = new List<GrupoTempo>(); dias.Add(x.Dia); } porDia[x.Dia].Add(x); }
        foreach (DateTime k in dias)
        {
            decimal h = Math.Round(HorasDoDia(porDia[k]), 2);
            int escalao = h <= 1.001m ? 1 : h <= 2.001m ? 2 : 0;
            decimal valorDia = 0;
            foreach (GrupoTempo x in porDia[k])
            {
                Dictionary<string, object> lp = null;
                foreach (string tp in tipos)
                {
                    lp = linhas.Find(l => S(l, "tipo") == tp && N(l, "tecnicos") == x.Tec && N(l, "ajudantes") == x.Aj && N(l, "aprendizes") == x.Ap);
                    if (lp != null) break;
                }
                if (lp == null) { x.SemPreco = true; avisos.Add("Tempo de " + x.Dia.ToString("dd-MM-yyyy") + " (" + x.Tec + " tec., " + x.Aj + " aj., " + x.Ap + " apr.): sem preco na tabela — linha sem valor."); }
                decimal pb = lp == null ? 0m : N(lp, "preco");
                decimal preco = lp == null ? 0m
                    : escalao == 1 ? (N(lp, "hora1") > 0 ? N(lp, "hora1") : Math.Round(pb * (1 + a1 / 100m), 2))
                    : escalao == 2 ? (N(lp, "hora2") > 0 ? N(lp, "hora2") : Math.Round(pb * (1 + a2 / 100m), 2)) : pb;
                int pessoas = (int)(x.Tec + x.Aj + x.Ap);
                Artigo a = pessoas <= 1 ? st1 : pessoas == 2 ? st2 : pessoas == 3 ? (st3.Existe ? st3 : st2) : (st4.Existe ? st4 : st2);
                if (!a.Existe) throw new Exception("A referencia " + a.Ref + " nao existe no PHC.");
                r.Add(new LinhaNova { Ref = a.Ref, Design = a.Design, Unidade = a.Unidade != "" ? a.Unidade : "h", Qtd = Math.Round(x.Horas, 2), Preco = preco, Servico = true, Armazem = 1, Quando = x.Dia });
                valorDia += Math.Round(x.Horas * preco, 2);
            }
            if (k.DayOfWeek == DayOfWeek.Saturday || k.DayOfWeek == DayOfWeek.Sunday)
            {
                decimal v = Math.Round(valorDia * fds / 100m, 2);
                Artigo af = sf.Existe ? sf : sd;
                if (!af.Existe) avisos.Add("Sem referencia para o acrescimo de fim de semana (" + v + " €).");
                else r.Add(new LinhaNova { Ref = af.Ref, Design = sf.Existe ? sf.Design : "Suplemento de fim de semana", Unidade = "un", Qtd = 1, Preco = v, Servico = true, Armazem = 1, Quando = k });
            }
        }
        return r;
    }

    // ---- FO preparada a partir da folha da plataforma (lida da produção: cliente, artigos, estados)
    class FOPreparada
    {
        public string Id = "", Numero = "", Tabela1 = "", Tecnico = "";
        public long No; public int Estab;
        public Dictionary<string, object> Cl = new Dictionary<string, object>();
        public Dictionary<string, object> F;
        public List<LinhaNova> Linhas = new List<LinhaNova>();
        public List<string> Avisos = new List<string>();
        public DateTime Criada; public DateTime? Prevista;
        public decimal Total;
        public List<string> Series = new List<string>();
    }

    Dictionary<string, object> LerCliente(SqlConnection p, long no, int estab)
    {
        DataTable dc = new DataTable();
        using (SqlCommand c = new SqlCommand("SELECT TOP 1 no, estab, nome, morada, local, codpost, ncont FROM cl WHERE no = @n AND estab = @e", p))
        {
            c.Parameters.AddWithValue("@n", no); c.Parameters.AddWithValue("@e", estab);
            using (SqlDataAdapter a = new SqlDataAdapter(c)) a.Fill(dc);
        }
        if (dc.Rows.Count == 0) throw new Exception("O cliente " + no + "/" + estab + " nao existe em " + BaseLeitura + ".");
        Dictionary<string, object> cl = new Dictionary<string, object>();
        foreach (DataColumn col in dc.Columns) cl[col.ColumnName] = dc.Rows[0][col] is string ? ((string)dc.Rows[0][col]).Trim() : dc.Rows[0][col];
        return cl;
    }

    Dictionary<string, object> tabelaPrecos;
    FOPreparada PrepararFO(Firestore fs, string folhaId, Dictionary<string, object> f)
    {
        FOPreparada x = new FOPreparada { Id = folhaId, F = f, Numero = S(f, "numero") };
        if (tabelaPrecos == null)
        {
            try { tabelaPrecos = LerDoc(fs, "config", "precosHora"); } catch { tabelaPrecos = new Dictionary<string, object>(); }
        }
        if (L(tabelaPrecos, "linhas").Count == 0) x.Avisos.Add("Sem tabela de preco/hora (config/precosHora): linhas de servico sem valor.");
        Cliente(S(f, "clienteId"), out x.No, out x.Estab);
        List<string> estados = new List<string>();
        using (SqlConnection p = Abrir(false))
        {
            x.Cl = LerCliente(p, x.No, x.Estab);
            using (SqlCommand c = new SqlCommand("SELECT DISTINCT tabela1 FROM bo WITH (NOLOCK) WHERE ndos = 114 AND tabela1 <> ''", p))
            using (SqlDataReader r = c.ExecuteReader()) while (r.Read()) estados.Add(Convert.ToString(r[0]).Trim());
            foreach (Dictionary<string, object> m in L(f, "materiais"))
            {
                string refa = S(m, "ref");
                LinhaNova ln = new LinhaNova { Ref = refa, Design = S(m, "descricao"), Unidade = S(m, "unidade"), Qtd = N(m, "qtd"), Quando = D(m, "em") ?? DateTime.Now, Series = Textos(m, "series") };
                LigarGuia(fs, ln, S(m, "guiaId"), S(m, "guiaLinha"), S(m, "guiaNumero"), x.Avisos);
                if (refa != "")
                {
                    Artigo a = LerArtigo(p, refa);
                    if (!a.Existe)
                    {
                        // referência que não é artigo do PHC (ex.: n.º de uma ficha): não se perde, vai na designação
                        x.Avisos.Add("Material " + refa + " nao existe no PHC: vai como linha sem referencia, com " + refa + " na designacao.");
                        ln.Ref = "";
                        if (ln.Design.IndexOf(refa, StringComparison.OrdinalIgnoreCase) < 0) ln.Design = (ln.Design + " " + refa).Trim();
                        if (ln.Design.Length > 60) ln.Design = ln.Design.Substring(0, 60);
                    }
                    else { ln.Preco = a.Pvp; ln.Servico = a.Servico; if (ln.Design == "") ln.Design = a.Design; if (a.Pvp == 0) x.Avisos.Add("Material " + refa + " sem PVP no PHC."); }
                }
                // o PHC só aceita um n.º de série por linha na fatura: equipamentos com vários n.º de série vão numa linha cada
                if (ln.Series.Count > 1)
                    foreach (string sr in ln.Series)
                        x.Linhas.Add(new LinhaNova { Ref = ln.Ref, Design = ln.Design, Unidade = ln.Unidade, Qtd = 1, Preco = ln.Preco, Servico = ln.Servico,
                                                     Armazem = ln.Armazem, Quando = ln.Quando, Series = new List<string> { sr }, GuiaBi = ln.GuiaBi, GuiaBo = ln.GuiaBo });
                else x.Linhas.Add(ln);
            }
            x.Linhas.AddRange(LinhasServico(p, f, tabelaPrecos, x.Avisos));
        }
        object pd; f.TryGetValue("pendencia", out pd);
        string pref = PrefixoEstado(S(f, "estado"), S(pd as Dictionary<string, object>, "motivo"));
        x.Tabela1 = estados.Find(e => e.StartsWith(pref)) ?? "";
        x.Tecnico = TecnicoPHC(S(f, "tecnicoNome"));
        x.Criada = D(f, "criadoEm") ?? DateTime.Now;
        x.Prevista = D(f, "dataPrevista");
        foreach (LinhaNova ln in x.Linhas) { x.Total += ln.Total; x.Series.AddRange(ln.Series); }
        return x;
    }

    // campos do cabeçalho que a plataforma manda (iguais na criação e na atualização)
    Dictionary<string, object> CabecalhoFO(FOPreparada x, DateTime agora)
    {
        Dictionary<string, object> f = x.F;
        Dictionary<string, object> cab = new Dictionary<string, object>
        {
            { "dataopen", (x.Prevista ?? x.Criada).Date },
            { "no", x.No }, { "estab", x.Estab }, { "nome", x.Cl["nome"] }, { "morada", x.Cl["morada"] }, { "local", x.Cl["local"] }, { "codpost", x.Cl["codpost"] }, { "ncont", x.Cl["ncont"] },
            { "tabela1", x.Tabela1 }, { "tabela2", x.Tecnico }, { "trab1", S(f, "contacto") }, { "trab5", TipoPHC(S(f, "tipo")) },
            { "u_davaria", S(f, "descricao") }, { "u_dinterve", S(f, "relatorio") },
            { "series", string.Join(",", x.Series.ToArray()) },
            { "etotaldeb", x.Total }, { "esdeb4", x.Total }, { "ebo_2tvall", x.Total }, { "ebo22_bins", x.Total }, { "ebo22_iva", x.Total * 0.23m },
            { "totaldeb", x.Total * PTE }, { "sdeb4", x.Total * PTE }, { "bo_2tvall", x.Total * PTE }, { "bo22_bins", x.Total * PTE }, { "bo22_iva", x.Total * 0.23m * PTE },
            { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
        };
        // n.º da nota de encomenda do cliente (registada na plataforma) -> «V/ Encomenda» da FO (bo.obranome); sem NE nao se mexe
        object neObj; f.TryGetValue("ne", out neObj);
        string ne = S(neObj as Dictionary<string, object>, "numero").Trim();
        if (ne != "") cab["obranome"] = ne;
        return cab;
    }

    // material importado de uma guia: liga a linha da FO à linha da guia 111 (já gravada pela ponte em phcTeste)
    Dictionary<string, Dictionary<string, object>> guiasCache = new Dictionary<string, Dictionary<string, object>>();
    void LigarGuia(Firestore fs, LinhaNova ln, string guiaId, string guiaLinha, string guiaNumero, List<string> avisos)
    {
        if (guiaId == "") return;
        Dictionary<string, object> g;
        if (!guiasCache.TryGetValue(guiaId, out g))
        {
            try { g = LerDoc(fs, "guias", guiaId); } catch { g = null; }
            guiasCache[guiaId] = g;
        }
        object pt = null;
        if (g != null) g.TryGetValue(Campo, out pt);
        Dictionary<string, object> ph = pt as Dictionary<string, object>;
        object ls = null;
        if (ph != null) ph.TryGetValue("linhas", out ls);
        string bi = S(ls as Dictionary<string, object>, guiaLinha);
        if (S(ph, "bostamp") == "" || bi == "") { avisos.Add("Material da guia " + (guiaNumero != "" ? guiaNumero : guiaId) + " sem a guia no PHC: linha gravada sem ligacao a guia."); return; }
        ln.GuiaBo = S(ph, "bostamp"); ln.GuiaBi = bi;
    }

    // linhas das guias ligadas a uma FO: quantidade já passada para FO (qtt2) e documento de destino, como a NetWorker
    static void AtualizarLinhasGuia(SqlConnection t, SqlTransaction tx, IEnumerable<string> guiaBis, long obrano, int boano)
    {
        foreach (string gb in guiaBis)
        {
            using (SqlCommand c = new SqlCommand(
                "UPDATE bi SET qtt2 = (SELECT ISNULL(SUM(x.qtt), 0) FROM bi x WHERE x.obistamp = @g AND x.ndos = 114), " +
                "fno = @n, adoc = @a, nmdoc = 'Folha de Obra', ndoc = 114, fdata = @d WHERE bistamp = @g AND ndos = 111", t, tx))
            {
                c.Parameters.AddWithValue("@g", gb); c.Parameters.AddWithValue("@n", obrano);
                c.Parameters.AddWithValue("@a", obrano.ToString(CultureInfo.InvariantCulture)); c.Parameters.AddWithValue("@d", DateTime.Today);
                c.ExecuteNonQuery();
            }
        }
    }

    // linhas (bi, bi2, boma) e reservas; devolve o n.º de séries gravadas
    int GravarLinhasFO(SqlConnection t, SqlTransaction tx, FOPreparada x, string bostamp, long obrano, int boanoAtual, DateTime agora, List<string> fora, int ordemInicial)
    {
        bool reservar = cfg.Get("ReservarNoPHC", "1") == "1";
        int ordem = ordemInicial, nSeries = 0;
        foreach (LinhaNova ln in x.Linhas)
            if (ln.Ref != "") { CopiarMestre(t, tx, "st", "ref = @a", ln.Ref, null); CopiarMestre(t, tx, "sa", "ref = @a AND armazem = @b", ln.Ref, ln.Armazem); }
        foreach (LinhaNova ln in x.Linhas)
        {
            ordem += 100;
            string bistamp = NovoStamp();
            bool material = !ln.Servico;
            Dictionary<string, object> bi = new Dictionary<string, object>
            {
                { "bistamp", bistamp }, { "bostamp", bostamp }, { "ndos", 114 }, { "nmdos", "Folha de Obra" }, { "obrano", obrano }, { "lordem", ordem },
                { "ref", ln.Ref }, { "design", ln.Design }, { "unidade", ln.Unidade }, { "qtt", ln.Qtd },
                { "iva", 23 }, { "tabiva", 2 }, { "armazem", ln.Armazem }, { "stipo", 4 },
                { "no", x.No }, { "estab", x.Estab }, { "nome", x.Cl["nome"] }, { "morada", x.Cl["morada"] }, { "local", x.Cl["local"] }, { "codpost", x.Cl["codpost"] },
                { "edebito", ln.Preco }, { "ettdeb", ln.Total }, { "debito", ln.Preco * PTE }, { "ttdeb", ln.Total * PTE },
                { "dedata", ln.Quando }, { "ousrinis", "PONTE" }, { "ousrdata", agora }, { "ousrhora", Hora(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora }, { "usrhora", Hora(agora) },
            };
            if (ln.GuiaBi != "") { bi["obistamp"] = ln.GuiaBi; bi["oobistamp"] = ln.GuiaBi; bi["oobostamp"] = ln.GuiaBo; }
            if (ln.Servico) { bi["stns"] = true; bi["cpoc"] = 50; bi["epu"] = ln.Preco; bi["pu"] = ln.Preco * PTE; bi["vendedor"] = 101; bi["vendnm"] = "tecnica"; }
            else
            {
                bi["dataobra"] = ln.Quando;
                bi["rescli"] = reservar && ln.Ref != "";
                if (ln.Series.Count > 0) { bi["noserie"] = true; bi["series"] = string.Join(",", ln.Series.ToArray()); }
            }
            fora.AddRange(Gravar(t, tx, "bi", bi));
            fora.AddRange(Gravar(t, tx, "bi2", new Dictionary<string, object> { { "bi2stamp", bistamp }, { "bostamp", bostamp }, { "ousrdata", agora }, { "usrdata", agora } }));
            foreach (string sr in ln.Series)
            {
                fora.AddRange(Gravar(t, tx, "boma", new Dictionary<string, object>
                {
                    { "bomastamp", NovoStamp() }, { "bostamp", bostamp }, { "bistamp", bistamp }, { "serie", sr }, { "ref", ln.Ref }, { "design", ln.Design },
                    { "ndos", 114 }, { "nmdos", "Folha de Obra" }, { "armazem", 99 }, { "obrano", obrano }, { "dataobra", x.Criada.Date },
                    { "ousrinis", "PONTE" }, { "ousrdata", agora }, { "usrinis", "PONTE" }, { "usrdata", agora.Date },
                }));
                nSeries++;
            }
            // a reserva (st.qttcli / sa.rescli) é feita pelo próprio PHC ao gravar a linha com rescli = 1 (confirmado na TESTE a 07/12)
        }
        List<string> gbs = new List<string>();
        foreach (LinhaNova ln in x.Linhas) if (ln.GuiaBi != "" && !gbs.Contains(ln.GuiaBi)) gbs.Add(ln.GuiaBi);
        AtualizarLinhasGuia(t, tx, gbs, obrano, boanoAtual);
        return nSeries;
    }

    static void Reservar(SqlConnection t, SqlTransaction tx, string refa, int armazem, decimal qtd)
    {
        using (SqlCommand c = new SqlCommand("UPDATE st SET qttcli = qttcli + @q WHERE ref = @r; UPDATE sa SET rescli = rescli + @q WHERE ref = @r AND armazem = @a", t, tx))
        {
            c.Parameters.AddWithValue("@q", qtd); c.Parameters.AddWithValue("@r", refa); c.Parameters.AddWithValue("@a", armazem);
            c.ExecuteNonQuery();
        }
    }

    // Cria a FO 114. Devolve (bostamp, obrano, boano).
    string[] CriarFO(FOPreparada x, List<string> fora, out int nSeries)
    {
        DateTime agora = DateTime.Now;
        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction(IsolationLevel.Serializable))
        {
            try
            {
                int boano = x.Criada.Year;
                long obrano;
                // a série 114 não recomeça no início do ano: número = maior de sempre + 1
                using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(obrano), 0) + 1 FROM bo WITH (UPDLOCK, HOLDLOCK) WHERE ndos = 114", t, tx))
                { c.Parameters.AddWithValue("@a", boano); obrano = Convert.ToInt64(c.ExecuteScalar()); }
                // produção: o mesmo n.º da folha da plataforma (a numeração da plataforma segue a do PHC), se estiver livre
                Match mn = Regex.Match(x.Numero ?? "", @"^FO-\d{4}-(\d+)$");
                if (Producao && mn.Success)
                {
                    long quer = long.Parse(mn.Groups[1].Value, CultureInfo.InvariantCulture);
                    using (SqlCommand c = new SqlCommand("SELECT COUNT(*) FROM bo WITH (UPDLOCK, HOLDLOCK) WHERE ndos = 114 AND obrano = @n", t, tx))
                    { c.Parameters.AddWithValue("@n", quer); if (Convert.ToInt32(c.ExecuteScalar()) == 0) obrano = quer; }
                }
                CopiarMestre(t, tx, "cl", "no = @a AND estab = @b", x.No, x.Estab);
                string bostamp = NovoStamp();
                Dictionary<string, object> bo = CabecalhoFO(x, agora);
                bo["bostamp"] = bostamp; bo["ndos"] = 114; bo["nmdos"] = "Folha de Obra"; bo["obrano"] = obrano; bo["boano"] = boano; bo["origem"] = "BO";
                bo["dataobra"] = x.Criada.Date; bo["vendedor"] = 101; bo["vendnm"] = "tecnica";
                bo["ousrinis"] = "PONTE"; bo["ousrdata"] = agora.Date; bo["ousrhora"] = HoraMin(agora);
                fora.AddRange(Gravar(t, tx, "bo", bo));
                fora.AddRange(Gravar(t, tx, "bo2", new Dictionary<string, object>
                {
                    { "bo2stamp", bostamp }, { "xpdhora", x.Prevista.HasValue ? HoraMin(x.Prevista.Value) : "09:00" }, { "codpost", x.Cl["codpost"] }, { "telefone", S(x.F, "telefone") },
                    { "contacto", S(x.F, "contacto") }, { "email", S(x.F, "clienteEmail") },
                    { "ousrinis", "PONTE" }, { "ousrdata", agora }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora }, { "usrhora", HoraMin(agora) },
                }));
                fora.AddRange(Gravar(t, tx, "bo3", new Dictionary<string, object>
                {
                    { "bo3stamp", bostamp }, { "synceyepeak", 1 },
                    { "ousrinis", "PONTE" }, { "ousrdata", agora }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora }, { "usrhora", HoraMin(agora) },
                }));
                nSeries = GravarLinhasFO(t, tx, x, bostamp, obrano, boano, agora, fora, 0);
                tx.Commit();
                return new[] { bostamp, obrano.ToString(CultureInfo.InvariantCulture), boano.ToString(CultureInfo.InvariantCulture) };
            }
            catch { tx.Rollback(); throw; }
        }
    }

    // Atualiza uma FO já gravada: cabeçalho e as linhas que a ponte gravou (ousrinis = PONTE, ainda não faturadas);
    // as outras linhas (PHC/NetWorker) ficam como estão. As reservas das linhas substituídas são desfeitas.
    // Devolve null se a FO já não existe ou está fechada (nada é alterado).
    // manterLinhas: NE já pedida ao cliente (ou faturada): os valores enviados não mudam; só o cabeçalho (estado…) é atualizado
    string AtualizarFO(FOPreparada x, string bostamp, List<string> fora, bool manterLinhas = false)
    {
        DateTime agora = DateTime.Now;
        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction(IsolationLevel.Serializable))
        {
            try
            {
                long obrano; int boano; bool fechada;
                using (SqlCommand c = new SqlCommand("SELECT obrano, boano, fechada FROM bo WITH (UPDLOCK) WHERE bostamp = @s AND ndos = 114", t, tx))
                {
                    c.Parameters.AddWithValue("@s", bostamp);
                    using (SqlDataReader r = c.ExecuteReader())
                    {
                        if (!r.Read()) { r.Close(); tx.Rollback(); return null; }
                        obrano = Convert.ToInt64(r["obrano"]); boano = Convert.ToInt32(r["boano"]); fechada = r["fechada"] is bool && (bool)r["fechada"];
                    }
                }
                if (fechada) { tx.Rollback(); return "fechada"; }
                if (!manterLinhas)
                {
                // linhas da ponte ainda não faturadas: desfazer reservas e apagar (bi, bi2, boma)
                DataTable ant = new DataTable();
                using (SqlCommand c = new SqlCommand("SELECT bistamp, ref, armazem, qtt, rescli, stns, obistamp FROM bi WHERE bostamp = @s AND ousrinis = 'PONTE' AND fno = 0", t, tx))
                {
                    c.Parameters.AddWithValue("@s", bostamp);
                    using (SqlDataAdapter a = new SqlDataAdapter(c)) a.Fill(ant);
                }
                List<string> antigasGuia = new List<string>();
                foreach (DataRow r in ant.Rows)
                {
                    bool res = r["rescli"] is bool && (bool)r["rescli"], sv = r["stns"] is bool && (bool)r["stns"];
                    string refa = Convert.ToString(r["ref"]).Trim();
                    // ao apagar a linha, o PHC desfaz a reserva sozinho
                    string ob = Convert.ToString(r["obistamp"]).Trim();
                    if (ob != "" && !antigasGuia.Contains(ob)) antigasGuia.Add(ob);
                    string bs = Convert.ToString(r["bistamp"]);
                    using (SqlCommand c = new SqlCommand("DELETE FROM boma WHERE bistamp = @b; DELETE FROM bi2 WHERE bi2stamp = @b; DELETE FROM bi WHERE bistamp = @b", t, tx))
                    { c.Parameters.AddWithValue("@b", bs); c.ExecuteNonQuery(); }
                }
                int ordem;
                using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(lordem), 0) FROM bi WHERE bostamp = @s", t, tx))
                { c.Parameters.AddWithValue("@s", bostamp); ordem = Convert.ToInt32(c.ExecuteScalar()); }
                GravarLinhasFO(t, tx, x, bostamp, obrano, boano, agora, fora, ordem);
                AtualizarLinhasGuia(t, tx, antigasGuia, obrano, boano);   // material que deixou de vir da guia: qtt2 recalculado
                }
                // cabeçalho: os campos da plataforma; os totais contam também as linhas que não são da ponte
                Dictionary<string, object> cab = CabecalhoFO(x, agora);
                if (x.Id.StartsWith("phc-"))
                    foreach (string k in new[] { "trab1", "trab5", "u_davaria", "u_dinterve", "tabela1", "tabela2", "series" })
                        if (cab.ContainsKey(k) && cab[k] is string && (string)cab[k] == "") cab.Remove(k);
                decimal total;
                using (SqlCommand c = new SqlCommand("SELECT ISNULL(SUM(ettdeb), 0) FROM bi WHERE bostamp = @s", t, tx))
                { c.Parameters.AddWithValue("@s", bostamp); total = Convert.ToDecimal(c.ExecuteScalar()); }
                foreach (string k in new[] { "etotaldeb", "esdeb4", "ebo_2tvall", "ebo22_bins" }) cab[k] = total;
                cab["ebo22_iva"] = total * 0.23m;
                foreach (string k in new[] { "totaldeb", "sdeb4", "bo_2tvall", "bo22_bins" }) cab[k] = total * PTE;
                cab["bo22_iva"] = total * 0.23m * PTE;
                Atualizar(t, tx, "bo", "bostamp", bostamp, cab, fora);
                Dictionary<string, object> b2 = new Dictionary<string, object>
                {
                    { "xpdhora", x.Prevista.HasValue ? HoraMin(x.Prevista.Value) : "09:00" }, { "usrinis", "PONTE" }, { "usrdata", agora }, { "usrhora", HoraMin(agora) },
                    { "telefone", S(x.F, "telefone") }, { "contacto", S(x.F, "contacto") }, { "email", S(x.F, "clienteEmail") },
                };
                if (x.Id.StartsWith("phc-")) foreach (string k in new[] { "telefone", "contacto", "email" }) if ((string)b2[k] == "") b2.Remove(k);
                // o telefone geral do cliente (que a plataforma mostra quando a FO não tem contacto próprio) não passa a contacto da FO:
                // com «Contacto Climatização» na ficha, vai esse; sem ele, fica vazio (o PHC continua a mostrar o geral)
                if (b2.ContainsKey("telefone") || b2.ContainsKey("email"))
                {
                    string[] cl = new string[6];
                    using (SqlCommand c = new SqlCommand("SELECT TOP 1 ISNULL(cl.telefone,''), ISNULL(cl.tlmvl,''), ISNULL(cl.c3tacto,''), ISNULL(cl.c3tele,''), ISNULL(cl.email,''), ISNULL(CAST(cl.c3email AS NVARCHAR(500)),'') FROM bo JOIN cl ON cl.no = bo.no AND cl.estab = ISNULL(bo.estab, 0) WHERE bo.bostamp = @s", t, tx))
                    {
                        c.Parameters.AddWithValue("@s", bostamp);
                        try { using (SqlDataReader r = c.ExecuteReader()) if (r.Read()) for (int i = 0; i < 6; i++) cl[i] = Convert.ToString(r[i]).Trim(); }
                        catch (SqlException) { cl[0] = null; }   // sem c3tacto/c3tele/c3email nesta base
                    }
                    string tel = b2.ContainsKey("telefone") ? ((string)b2["telefone"]).Trim() : "";
                    if (cl[0] != null && tel != "" && (tel == cl[0] || tel == cl[1]))
                    {
                        b2["telefone"] = cl[3] ?? "";
                        if (cl[3] != "" && cl[2] != "" && (S(x.F, "contacto") == "" || S(x.F, "contacto") == cl[2])) b2["contacto"] = cl[2];
                    }
                    string em = b2.ContainsKey("email") ? ((string)b2["email"]).Trim() : "";
                    if (cl[0] != null && em != "" && em.Equals(cl[4], StringComparison.OrdinalIgnoreCase))
                        b2["email"] = PhcSql.Emails(cl[5]);   // email geral -> o do Contacto Climatização (vazio se não houver)
                }
                Atualizar(t, tx, "bo2", "bo2stamp", bostamp, b2, fora);
                tx.Commit();
                return obrano + "/" + boano;
            }
            catch { tx.Rollback(); throw; }
        }
    }

    // Folha anulada na plataforma depois de gravada: retira as linhas da ponte ainda não faturadas (o PHC desfaz as reservas)
    // e acerta os totais. O documento fica no PHC para ser fechado/anulado lá.
    string RetirarLinhasFO(string bostamp)
    {
        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction(IsolationLevel.Serializable))
        {
            try
            {
                int n = 0;
                bool fechada = false;
                using (SqlCommand c = new SqlCommand("SELECT fechada FROM bo WITH (UPDLOCK) WHERE bostamp = @s AND ndos = 114", t, tx))
                { c.Parameters.AddWithValue("@s", bostamp); object o = c.ExecuteScalar(); if (o == null) { tx.Rollback(); return "a FO ja nao existe no PHC."; } fechada = o is bool && (bool)o; }
                if (fechada) { tx.Rollback(); return "a FO ja esta fechada no PHC (nada alterado)."; }
                using (SqlCommand c = new SqlCommand("DELETE FROM boma WHERE bistamp IN (SELECT bistamp FROM bi WHERE bostamp = @s AND ousrinis = 'PONTE' AND fno = 0); " +
                    "DELETE FROM bi2 WHERE bi2stamp IN (SELECT bistamp FROM bi WHERE bostamp = @s AND ousrinis = 'PONTE' AND fno = 0); " +
                    "DELETE FROM bi WHERE bostamp = @s AND ousrinis = 'PONTE' AND fno = 0", t, tx))
                { c.Parameters.AddWithValue("@s", bostamp); n = c.ExecuteNonQuery(); }
                decimal total;
                using (SqlCommand c = new SqlCommand("SELECT ISNULL(SUM(ettdeb), 0) FROM bi WHERE bostamp = @s", t, tx))
                { c.Parameters.AddWithValue("@s", bostamp); total = Convert.ToDecimal(c.ExecuteScalar()); }
                Dictionary<string, object> cab = new Dictionary<string, object>();
                foreach (string k in new[] { "etotaldeb", "esdeb4", "ebo_2tvall", "ebo22_bins" }) cab[k] = total;
                cab["ebo22_iva"] = total * 0.23m;
                foreach (string k in new[] { "totaldeb", "sdeb4", "bo_2tvall", "bo22_bins" }) cab[k] = total * PTE;
                cab["bo22_iva"] = total * 0.23m * PTE;
                cab["usrinis"] = "PONTE"; cab["usrdata"] = DateTime.Now.Date; cab["usrhora"] = HoraMin(DateTime.Now);
                Atualizar(t, tx, "bo", "bostamp", bostamp, cab, new List<string>());
                tx.Commit();
                return "linhas da plataforma retiradas da FO.";
            }
            catch { tx.Rollback(); throw; }
        }
    }

    void Atualizar(SqlConnection t, SqlTransaction tx, string tab, string chave, string valor, Dictionary<string, object> v, List<string> fora)
    {
        Dictionary<string, int> cols = Tamanhos(t, tx, tab);
        List<string> sets = new List<string>();
        using (SqlCommand c = new SqlCommand("", t, tx))
        {
            int i = 0;
            foreach (KeyValuePair<string, object> kv in v)
            {
                int max;
                if (!cols.TryGetValue(kv.Key, out max)) { fora.Add(tab + "." + kv.Key); continue; }
                object val = kv.Value;
                if (val is string && max > 0 && ((string)val).Length > max) val = ((string)val).Substring(0, max);
                sets.Add("[" + kv.Key + "] = @p" + i);
                c.Parameters.AddWithValue("@p" + i, val ?? DBNull.Value);
                i++;
            }
            if (sets.Count == 0) return;
            c.CommandText = "UPDATE " + tab + " SET " + string.Join(", ", sets.ToArray()) + " WHERE " + chave + " = @chave";
            c.Parameters.AddWithValue("@chave", valor);
            c.ExecuteNonQuery();
        }
    }

    List<string> Resumo(FOPreparada x, List<string> fora, int nSeries)
    {
        List<string> o = new List<string>();
        o.Add("Cliente " + x.No + (x.Estab != 0 ? "/" + x.Estab : "") + " " + x.Cl["nome"] + " · estado PHC «" + x.Tabela1 + "» · tecnico «" + x.Tecnico + "»");
        o.Add(x.Linhas.Count + " linhas · " + nSeries + " n.º de serie · total " + x.Total.ToString("0.00", CultureInfo.InvariantCulture) + " EUR s/IVA");
        foreach (LinhaNova ln in x.Linhas)
            o.Add("   " + (ln.Ref == "" ? "(sem ref.)" : ln.Ref) + " · " + ln.Design + " · " + ln.Qtd.ToString("0.###", CultureInfo.InvariantCulture) + " " + ln.Unidade +
                  " x " + ln.Preco.ToString("0.00", CultureInfo.InvariantCulture) + " = " + ln.Total.ToString("0.00", CultureInfo.InvariantCulture) + (ln.Series.Count > 0 ? " · series " + string.Join(", ", ln.Series.ToArray()) : ""));
        if (fora.Count > 0) o.Add("Campos que nao existem nesta base (ignorados): " + string.Join(", ", fora.ToArray()));
        foreach (string a in x.Avisos) o.Add("AVISO: " + a);
        return o;
    }

    // /teste-escrever-fo ID_DA_FOLHA: grava na base TESTE uma FO 114 com os dados da folha da plataforma (nada muda no Firebase)
    public List<string> EscreverFO(Firestore fs, string folhaId)
    {
        FOPreparada x = PrepararFO(fs, folhaId, LerDoc(fs, "folhas", folhaId));
        List<string> fora = new List<string>();
        int nSeries;
        string[] r = CriarFO(x, fora, out nSeries);
        List<string> o = new List<string>();
        o.Add("Criada em " + BaseTeste + ": Folha de Obra n.º " + r[1] + "/" + r[2] + " (da folha " + x.Numero + ", " + folhaId + ")");
        o.AddRange(Resumo(x, fora, nSeries));
        o.Add("Abra-a no PHC (empresa " + BaseTeste + ") e confirme: cabecalho, linhas, valores, n.º de serie e reservas. Para apagar: /teste-apagar 114 " + r[1] + " " + r[2]);
        return o;
    }

    // ---- escrita automática na base TESTE (EscreverTeste=1): folhas criadas na plataforma e alteradas desde a última vez.
    // O resultado volta à folha no campo phcTeste {bostamp, obrano, ano, base, em, erro} — nunca no n.º da folha.
    public int CicloFolhasTeste(Firestore fs)
    {
        string fMarca = FicheiroMarca("estado_escrita_teste.txt");
        DateTime desde = Desde(fMarca);
        List<KeyValuePair<string, Dictionary<string, object>>> l = fs.ConsultarDesde("folhas", "atualizadoEm", desde, 20);
        int n = 0;
        DateTime marca = desde;
        tabelaPrecos = null;
        guiasCache.Clear();
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in l)
        {
            Dictionary<string, object> f = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> c in kv.Value) f[c.Key] = FS(c.Value);
            DateTime? at = D(f, "atualizadoEm");
            if (at.HasValue && at.Value.ToUniversalTime() > marca) marca = at.Value.ToUniversalTime();
            bool dePHC = kv.Key.StartsWith("phc-");
            object pt; f.TryGetValue(Campo, out pt);
            string bostamp = S(pt as Dictionary<string, object>, "bostamp");
            if (dePHC)
            {
                // folhas vindas do PHC (NetWorker): só na produção, e só alterações feitas na plataforma (não as da própria sincronização)
                if (!Producao || S(f, "atualizadoPor") == "phc" || S(f, "atualizadoPor") == "" || (f.ContainsKey("phcFechada") && f["phcFechada"] is bool && (bool)f["phcFechada"])) continue;
                if (bostamp == "") bostamp = S(f, "phcStamp");
                if (bostamp == "") continue;
            }
            else if (Producao && (D(f, "criadoEm") ?? DateTime.MinValue) < DataCorte) continue;   // folhas de antes do corte (testes) não vão para a produção
            if (S(f, "estado") == "Anulada")
            {
                if (Producao && bostamp != "" && !dePHC)
                {
                    try
                    {
                        string r = RetirarLinhasFO(bostamp);
                        Documento da = new Documento { Id = kv.Key }, ma = new Documento();
                        ma.Texto("bostamp", bostamp); ma.Texto("base", BaseAlvo); ma.Data("em", DateTime.Now); ma.Texto("erro", "");
                        ma.Texto("avisos", "Folha anulada na plataforma: " + r + " Feche/anule a FO no PHC.");
                        da.Mapa(Campo, ma);
                        fs.Gravar("folhas", new List<Documento> { da });
                        Log.Info("Escrita " + Rotulo + ": " + S(f, "numero") + " anulada na plataforma -> " + r);
                    }
                    catch (Exception e) { Log.Erro("Escrita " + Rotulo + ": anular " + kv.Key + ": " + e.Message); }
                }
                continue;
            }
            Documento d = new Documento { Id = kv.Key };
            Documento m = new Documento();
            try
            {
                FOPreparada x = PrepararFO(fs, kv.Key, f);
                List<string> fora = new List<string>();
                string res = null;
                // NE já pedida ao cliente (Aguarda NE, ou nePedidaEm) ou faturada: as linhas (valores) do PHC não se mexem
                bool manter = S(f, "estado") == "Aguarda NE" || S(f, "estado") == "Faturada" || D(f, "nePedidaEm").HasValue;
                if (manter && bostamp != "") fora.Add("NE ja pedida ao cliente: as linhas (tempos, material, valores) desta FO no PHC nao foram alteradas; so o estado.");
                if (bostamp != "") res = AtualizarFO(x, bostamp, fora, manter);
                if (res == "fechada")
                {
                    Log.Info("Escrita " + Rotulo + ": " + x.Numero + " ja esta fechada no PHC; nao foi alterada.");
                    if (!dePHC)
                    {
                        Documento df = new Documento { Id = kv.Key }, mf = new Documento();
                        mf.Texto("bostamp", bostamp); mf.Texto("base", BaseAlvo); mf.Data("em", DateTime.Now); mf.Texto("erro", "");
                        mf.Texto("avisos", "A FO ja esta fechada no PHC: as alteracoes feitas na plataforma depois disso nao foram gravadas no PHC.");
                        df.Mapa(Campo, mf);
                        fs.Gravar("folhas", new List<Documento> { df });
                    }
                    continue;
                }
                if (res == null && dePHC) { Log.Erro("Escrita " + Rotulo + ": a FO do PHC de " + kv.Key + " ja nao existe."); continue; }
                if (res == null)
                {
                    int ns;
                    string[] r = CriarFO(x, fora, out ns);
                    bostamp = r[0]; res = r[1] + "/" + r[2];
                    m.Texto("bostamp", bostamp); m.Inteiro("obrano", long.Parse(r[1], CultureInfo.InvariantCulture)); m.Inteiro("ano", long.Parse(r[2], CultureInfo.InvariantCulture));
                    // produção: o n.º do PHC devia ser o da folha; se estava ocupado, a folha passa a ter o n.º do PHC
                    string numPHC = "FO-" + r[2] + "-" + long.Parse(r[1], CultureInfo.InvariantCulture).ToString("0000", CultureInfo.InvariantCulture);
                    if (Producao && numPHC != x.Numero)
                    {
                        d.Texto("numero", numPHC);
                        x.Avisos.Add("O n.º " + x.Numero + " ja existia no PHC: a folha passou a " + numPHC + ".");
                    }
                }
                else
                {
                    m.Texto("bostamp", bostamp);
                    string[] p = res.Split('/');
                    m.Inteiro("obrano", long.Parse(p[0], CultureInfo.InvariantCulture)); m.Inteiro("ano", long.Parse(p[1], CultureInfo.InvariantCulture));
                }
                m.Texto("base", BaseAlvo); m.Data("em", DateTime.Now); m.Texto("erro", "");
                m.Inteiro("linhas", x.Linhas.Count);
                m.Texto("avisos", string.Join(" | ", x.Avisos.ToArray()));
                Log.Info("Escrita " + Rotulo + ": " + x.Numero + " -> FO " + res + " (" + x.Linhas.Count + " linhas, " + x.Total.ToString("0.00", CultureInfo.InvariantCulture) + " EUR)");
                n++;
            }
            catch (Exception e)
            {
                if (bostamp != "") m.Texto("bostamp", bostamp);
                m.Texto("base", BaseAlvo); m.Data("em", DateTime.Now); m.Texto("erro", e.Message);
                Log.Erro("Escrita " + Rotulo + " de " + kv.Key + ": " + e.Message);
            }
            d.Mapa(Campo, m);
            fs.Gravar("folhas", new List<Documento> { d });
        }
        File.WriteAllText(fMarca, marca.ToString("o", CultureInfo.InvariantCulture));
        return n;
    }

    // Cria a guia 111 a partir da guia da plataforma. Devolve o resumo; em stamps: bostamp, obrano, boano e id da linha -> bistamp.
    List<string> CriarGuia(string guiaId, Dictionary<string, object> g, Dictionary<string, string> stamps)
    {
        if (cfg.Get("GuiasATSoArpuro", "0") != "1")
            throw new Exception("Recusado: confirme primeiro que o GuiasAT so le a base " + BaseLeitura + " e ponha GuiasATSoArpuro=1 no PontePHC.ini.");
        List<string> o = new List<string>(), avisos = new List<string>();
        long no; int estab;
        Cliente(S(g, "clienteId"), out no, out estab);
        Dictionary<string, object> cl;
        List<LinhaNova> linhas = new List<LinhaNova>();
        List<string> ids = new List<string>();
        string prefAtcud = "";
        DateTime saida = D(g, "dataSaida") ?? DateTime.Now;
        using (SqlConnection p = Abrir(false))
        {
            cl = LerCliente(p, no, estab);
            // ATCUD = código de validação da série (o mesmo das guias do ano) + «-» + número
            using (SqlCommand c = new SqlCommand("SELECT TOP 1 bo3.atcud FROM bo3 JOIN bo ON bo.bostamp = bo3.bo3stamp WHERE bo.ndos = 111 AND bo.boano = @a AND bo3.atcud LIKE '%-%' ORDER BY bo.obrano DESC", p))
            {
                c.Parameters.AddWithValue("@a", saida.Year);
                string x = Convert.ToString(c.ExecuteScalar() ?? "").Trim();
                if (x.Contains("-")) prefAtcud = x.Substring(0, x.LastIndexOf('-'));
            }
            if (prefAtcud == "") avisos.Add("Nao encontrei o codigo de validacao da serie 111 de " + saida.Year + ": ATCUD fica vazio.");
            foreach (Dictionary<string, object> l in L(g, "linhas"))
            {
                Artigo a = LerArtigo(p, S(l, "ref"));
                if (!a.Existe) throw new Exception("A referencia " + S(l, "ref") + " nao existe no PHC.");
                linhas.Add(new LinhaNova { Ref = a.Ref, Design = S(l, "design") != "" ? S(l, "design") : a.Design, Unidade = S(l, "unidade"), Qtd = N(l, "qtd"), Series = Textos(l, "series"), Quando = saida });
                ids.Add(S(l, "id"));
            }
        }
        string viatura = S(g, "viatura");
        DateTime agora = DateTime.Now;
        // O GuiasAT recusa guias com a hora de inicio ja passada (e adianta as que estao a menos de 10 min). Como o material so sai
        // depois do codigo AT, uma hora ja passada ou muito proxima passa para daqui a 12 min (o GuiasAT ainda a pode acertar).
        DateTime minimo = agora.AddMinutes(12);
        if (saida < minimo)
        {
            DateTime nova = new DateTime(minimo.Year, minimo.Month, minimo.Day, minimo.Hour, minimo.Minute, 0);
            Log.Info("Guia " + guiaId + ": hora de saida " + saida.ToString("dd-MM-yyyy HH:mm") + " ja passada ou muito proxima; passa para " + nova.ToString("HH:mm") + ".");
            stamps["saidaAjustada"] = saida.ToString("HH:mm") + " -> " + nova.ToString("HH:mm");
            saida = nova;
            for (int i = 0; i < linhas.Count; i++) linhas[i].Quando = saida;
        }
        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction(IsolationLevel.Serializable))
        {
            try
            {
                int boano = saida.Year;
                long obrano;
                using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(obrano), 0) + 1 FROM bo WITH (UPDLOCK, HOLDLOCK) WHERE ndos = 111 AND boano = @a", t, tx))
                { c.Parameters.AddWithValue("@a", boano); obrano = Convert.ToInt64(c.ExecuteScalar()); }
                CopiarMestre(t, tx, "cl", "no = @a AND estab = @b", no, estab);
                foreach (LinhaNova ln in linhas) { CopiarMestre(t, tx, "st", "ref = @a", ln.Ref, null); CopiarMestre(t, tx, "sa", "ref = @a AND armazem = @b", ln.Ref, 99); }
                string bostamp = NovoStamp();
                List<string> fora = new List<string>();
                fora.AddRange(Gravar(t, tx, "bo", new Dictionary<string, object>
                {
                    { "bostamp", bostamp }, { "ndos", 111 }, { "nmdos", "Guia Transporte AC" }, { "obrano", obrano }, { "boano", boano }, { "origem", "BO" },
                    { "dataobra", saida.Date }, { "no", no }, { "estab", estab }, { "nome", cl["nome"] }, { "morada", cl["morada"] }, { "local", cl["local"] },
                    { "codpost", cl["codpost"] }, { "ncont", cl["ncont"] }, { "maquina", viatura },
                    { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                }));
                fora.AddRange(Gravar(t, tx, "bo2", new Dictionary<string, object>
                {
                    { "bo2stamp", bostamp }, { "versaochave", 1 }, { "tiposaft", "GT" }, { "idserie", "BO" },
                    // «Local de carga»: texto da tabela de moradas do PHC (o GuiasAT vai lá buscar a morada que comunica à AT)
                    { "carga", cfg.Get("LocalCarga111", "OAZ | Arpuro & Redemóvel") }, { "descar", cl["nome"] },
                    { "xpdviatura", viatura }, { "xpddata", saida.Date }, { "xpdhora", HoraMin(saida) }, { "assinatura", bostamp },
                    // segunda proteção: na base de testes a guia já leva um «código AT» falso, para nenhum programa a tentar comunicar;
                    // na produção fica vazio para o GuiasAT a comunicar
                    { "atcodeid", Producao ? "" : "TESTE" },
                    { "ousrdata", agora }, { "usrdata", agora },
                }));
                fora.AddRange(Gravar(t, tx, "bo3", new Dictionary<string, object>
                {
                    { "bo3stamp", bostamp }, { "taxpointdt", saida.Date }, { "atcud", prefAtcud == "" ? "" : prefAtcud + "-" + obrano }, { "synceyepeak", 1 },
                    { "ousrdata", agora }, { "usrdata", agora },
                }));
                int ordem = 100;
                for (int i = 0; i < linhas.Count; i++)
                {
                    LinhaNova ln = linhas[i];
                    ordem += 100;
                    string bistamp = NovoStamp();
                    if (ids[i] != "") stamps["l:" + ids[i]] = bistamp;
                    fora.AddRange(Gravar(t, tx, "bi", new Dictionary<string, object>
                    {
                        { "bistamp", bistamp }, { "bostamp", bostamp }, { "ndos", 111 }, { "nmdos", "Guia Transporte AC" }, { "obrano", obrano }, { "lordem", ordem },
                        { "ref", ln.Ref }, { "design", ln.Design }, { "unidade", ln.Unidade }, { "qtt", ln.Qtd }, { "iva", 23 }, { "tabiva", 2 }, { "armazem", 99 }, { "stipo", 1 },
                        { "no", no }, { "nome", cl["nome"] }, { "morada", cl["morada"] }, { "local", cl["local"] }, { "codpost", cl["codpost"] },
                        { "dataobra", saida.Date }, { "maquina", viatura }, { "noserie", true },
                        { "series", ln.Series.Count > 0 ? string.Join(",", ln.Series.ToArray()) : ln.Ref },
                        { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                    }));
                }
                tx.Commit();
                stamps["bostamp"] = bostamp; stamps["obrano"] = obrano.ToString(CultureInfo.InvariantCulture); stamps["ano"] = boano.ToString(CultureInfo.InvariantCulture);
                o.Add("Criada em " + BaseTeste + ": Guia de Transporte AC n.º " + obrano + "/" + boano + " (da guia " + guiaId + ") · ATCUD " + (prefAtcud == "" ? "(vazio)" : prefAtcud + "-" + obrano));
                o.Add("Cliente " + no + (estab != 0 ? "/" + estab : "") + " " + cl["nome"] + " · viatura " + viatura + " · saida " + saida.ToString("dd-MM-yyyy HH:mm"));
                foreach (LinhaNova ln in linhas)
                    o.Add("   " + ln.Ref + " · " + ln.Design + " · " + ln.Qtd.ToString("0.###", CultureInfo.InvariantCulture) + " " + ln.Unidade + (ln.Series.Count > 0 ? " · series " + string.Join(", ", ln.Series.ToArray()) : ""));
                if (fora.Count > 0) o.Add("Campos que nao existem nesta base (ignorados): " + string.Join(", ", fora.ToArray()));
                foreach (string a in avisos) o.Add("AVISO: " + a);
            }
            catch { tx.Rollback(); throw; }
        }
        return o;
    }

    // /teste-escrever-guia ID_DA_GUIA: grava na base TESTE uma Guia de Transporte AC (111) com os dados da guia da plataforma.
    // Exige GuiasATSoArpuro=1 no PontePHC.ini: o GuiasAT tem de olhar só para a base de produção (nenhuma guia de teste vai à AT).
    public List<string> EscreverGuia(Firestore fs, string guiaId)
    {
        Dictionary<string, string> st = new Dictionary<string, string>();
        List<string> o = CriarGuia(guiaId, LerDoc(fs, "guias", guiaId), st);
        o.Add("Abra-a no PHC (empresa " + BaseTeste + ") e confirme que abre e imprime. Leva o codigo AT «TESTE» (falso, para nunca ser comunicada). Para apagar: /teste-apagar 111 " + st["obrano"] + " " + st["ano"]);
        return o;
    }

    // ---- escrita automática das guias na TESTE (com EscreverTeste=1 e GuiasATSoArpuro=1): guias novas da plataforma -> 111.
    // O resultado volta à guia em phcTeste {bostamp, obrano, ano, base, em, erro, linhas {id da linha: bistamp}}.
    // documentos que falharam numa volta anterior (erro e ainda sem bostamp): tenta outra vez, no máximo de 10 em 10 minutos
    List<KeyValuePair<string, Dictionary<string, object>>> ParaRepetir(Firestore fs, string colecao, string estado, List<KeyValuePair<string, Dictionary<string, object>>> ja)
    {
        List<KeyValuePair<string, Dictionary<string, object>>> r = new List<KeyValuePair<string, Dictionary<string, object>>>();
        HashSet<string> ids = new HashSet<string>();
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in ja) ids.Add(kv.Key);
        try
        {
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.Consultar(colecao, "estado", estado, 20))
            {
                if (ids.Contains(kv.Key)) continue;
                object raw; kv.Value.TryGetValue(Campo, out raw);
                Dictionary<string, object> pt = FS(raw) as Dictionary<string, object>;
                if (pt == null || S(pt, "erro") == "" || S(pt, "bostamp") != "") continue;
                DateTime? em = D(pt, "em");
                if (em.HasValue && DateTime.UtcNow - em.Value.ToUniversalTime() < TimeSpan.FromMinutes(10)) continue;
                Log.Info("Escrita " + Rotulo + ": nova tentativa de " + colecao + "/" + kv.Key + " (erro anterior: " + S(pt, "erro") + ")");
                r.Add(kv);
            }
        }
        catch (Exception e) { Log.Erro("Repetir " + colecao + ": " + e.Message); }
        return r;
    }

    public int CicloGuiasTeste(Firestore fs)
    {
        if (cfg.Get("GuiasATSoArpuro", "0") != "1") return 0;
        string fMarca = FicheiroMarca("estado_escrita_teste_guias.txt");
        DateTime desde = Desde(fMarca);
        List<KeyValuePair<string, Dictionary<string, object>>> l = fs.ConsultarDesde("guias", "criadoEm", desde, 20);
        l.AddRange(ParaRepetir(fs, "guias", "Por comunicar", l));
        int n = 0;
        DateTime marca = desde;
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in l)
        {
            Dictionary<string, object> g = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> c in kv.Value) g[c.Key] = FS(c.Value);
            DateTime? cr = D(g, "criadoEm");
            if (cr.HasValue && cr.Value.ToUniversalTime() > marca) marca = cr.Value.ToUniversalTime();
            if (S(g, "estado") == "Anulada") continue;
            if (Producao && (cr ?? DateTime.MinValue) < DataCorte) continue;
            object pt; g.TryGetValue(Campo, out pt);
            if (S(pt as Dictionary<string, object>, "bostamp") != "") continue;
            Documento d = new Documento { Id = kv.Key };
            Documento m = new Documento();
            try
            {
                Dictionary<string, string> st = new Dictionary<string, string>();
                CriarGuia(kv.Key, g, st);
                m.Texto("bostamp", st["bostamp"]); m.Inteiro("obrano", long.Parse(st["obrano"], CultureInfo.InvariantCulture)); m.Inteiro("ano", long.Parse(st["ano"], CultureInfo.InvariantCulture));
                Documento ls = new Documento();
                foreach (KeyValuePair<string, string> s in st) if (s.Key.StartsWith("l:")) ls.Texto(s.Key.Substring(2), s.Value);
                m.Mapa("linhas", ls);
                m.Texto("base", BaseAlvo); m.Data("em", DateTime.Now); m.Texto("erro", "");
                if (st.ContainsKey("saidaAjustada")) m.Texto("saidaAjustada", st["saidaAjustada"]);
                Log.Info("Escrita " + Rotulo + ": guia " + kv.Key + " -> Guia 111 n.º " + st["obrano"] + "/" + st["ano"]);
                // ComunicarGuiasTeste=1 (só para testes, antes da produção): a guia fica «Comunicada» na plataforma com o código «TESTE»,
                // para se poder testar a importação para a folha. Nunca usar depois do corte com a NetWorker.
                if (!Producao && cfg.Get("ComunicarGuiasTeste", "0") == "1" && S(g, "estado") == "Por comunicar")
                {
                    d.Texto("estado", "Comunicada"); d.Texto("codigoAT", "TESTE"); d.Texto("numero", "GT-TESTE-" + st["obrano"]);
                    Documento h = new Documento();
                    h.Texto("estado", "Comunicada"); h.Texto("de", "Por comunicar"); h.Texto("uid", "ponte"); h.Texto("nome", "PontePHC (base de testes)");
                    h.Texto("nota", "Codigo AT ficticio: base de testes"); h.Data("em", DateTime.Now);
                    d.Acrescentar("historico", h);
                    d.HoraServidor("atualizadoEm");
                }
                n++;
            }
            catch (Exception e)
            {
                m.Texto("base", BaseAlvo); m.Data("em", DateTime.Now); m.Texto("erro", e.Message);
                Log.Erro("Escrita " + Rotulo + " da guia " + kv.Key + ": " + e.Message);
            }
            d.Mapa(Campo, m);
            fs.Gravar("guias", new List<Documento> { d });
        }
        File.WriteAllText(fMarca, marca.ToString("o", CultureInfo.InvariantCulture));
        return n;
    }
}

// ---------------------------------------------------------------- Fase 5 (produção): código AT das guias de volta à plataforma
partial class EscritaTeste
{
    // Guias «Por comunicar» já gravadas no PHC: quando o GuiasAT grava o código AT (bo2.atcodeid), a guia passa a «Comunicada»
    // (só então pode sair e ser impressa). Só na produção.
    public int AguardamCodigo;   // guias já gravadas no PHC ainda sem código AT (na última volta)
    // Anulação da guia no PHC: coluna «anulado» (bo2 ou bo) e, se existir, o motivo («Motivo Anulação», coluna com «motanul»).
    // Pode fixar-se no PontePHC.ini: AnuladoGuia=tabela.coluna e MotivoAnulacaoGuia=tabela.coluna. "" = por procurar; "-" = nao existe
    string colAnulado = "", colMotivo = "";
    string ProcurarColuna(SqlConnection p, string chaveIni, string[] tabelas, string padrao)
    {
        string ini = cfg.Get(chaveIni, "").Trim().ToLowerInvariant();
        if (System.Text.RegularExpressions.Regex.IsMatch(ini, "^(bo|bo2|bo3)\\.[a-z0-9_]+$")) return ini;
        foreach (string t in tabelas)
            using (SqlCommand c = new SqlCommand("SELECT TOP 1 COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t AND COLUMN_NAME LIKE @c ORDER BY LEN(COLUMN_NAME)", p))
            {
                c.Parameters.AddWithValue("@t", t); c.Parameters.AddWithValue("@c", padrao);
                object r = c.ExecuteScalar();
                if (r != null && r != DBNull.Value) return t + "." + Convert.ToString(r).ToLowerInvariant();
            }
        return "-";
    }
    bool AnuladaPHC(SqlConnection p, string bostamp, out string motivo)
    {
        motivo = "";
        if (colAnulado == "")
        {
            colAnulado = ProcurarColuna(p, "AnuladoGuia", new[] { "bo2", "bo" }, "anulado");
            colMotivo = ProcurarColuna(p, "MotivoAnulacaoGuia", new[] { "bo2", "bo", "bo3" }, "%motanul%");
            Log.Info("Anulacao das guias no PHC: " + (colAnulado == "-" ? "coluna «anulado» nao encontrada (bo2/bo): a plataforma nao fica a saber das anulacoes. Indique-a em AnuladoGuia=tabela.coluna." : colAnulado) +
                     (colMotivo == "-" ? "" : " · motivo em " + colMotivo) + ".");
        }
        if (colAnulado == "-") return false;
        string[] a = colAnulado.Split('.');
        string sel = "CAST(x.[" + a[1] + "] AS INT)";
        string junta = "";
        if (colMotivo != "-")
        {
            string[] m = colMotivo.Split('.');
            if (m[0] == a[0]) sel += ", CAST(x.[" + m[1] + "] AS NVARCHAR(300))";
            else { sel += ", CAST(y.[" + m[1] + "] AS NVARCHAR(300))"; junta = " LEFT JOIN " + m[0] + " y WITH (NOLOCK) ON y." + m[0] + "stamp = x." + a[0] + "stamp"; }
        }
        using (SqlCommand c = new SqlCommand("SELECT TOP 1 " + sel + " FROM " + a[0] + " x WITH (NOLOCK)" + junta + " WHERE x." + a[0] + "stamp = @s", p))
        {
            c.Parameters.AddWithValue("@s", bostamp);
            using (SqlDataReader r = c.ExecuteReader())
            {
                if (!r.Read() || r.IsDBNull(0) || r.GetInt32(0) == 0) return false;
                if (r.FieldCount > 1 && !r.IsDBNull(1)) motivo = r.GetString(1).Trim();
                return true;
            }
        }
    }
    // Como «Anular» na app: estado Anulada, histórico, o material reservado volta ao disponível e os n.º de série ficam livres.
    void AnularNaPlataforma(Firestore fs, string id, Dictionary<string, object> g, string motivo)
    {
        Dictionary<string, decimal> mov = new Dictionary<string, decimal>();
        foreach (Dictionary<string, object> l in L(g, "linhas"))
        {
            string art = S(l, "artigoId");
            decimal saldo = N(l, "qtd") - N(l, "consumido") - N(l, "devolvido");
            if (art != "" && saldo > 0) mov[art] = (mov.ContainsKey(art) ? mov[art] : 0m) + saldo;
        }
        Documento d = new Documento { Id = id };
        d.Texto("estado", "Anulada"); d.Texto("estadoAT", "");
        Documento h = new Documento();
        h.Texto("estado", "Anulada"); h.Texto("de", S(g, "estado")); h.Texto("uid", "ponte"); h.Texto("nome", "PHC");
        h.Texto("nota", "Anulada no PHC" + (motivo != "" ? ": " + motivo : "")); h.Data("em", DateTime.Now);
        d.Acrescentar("historico", h);
        d.HoraServidor("atualizadoEm"); d.Texto("atualizadoPor", "ponte");
        fs.Gravar("guias", new List<Documento> { d });
        List<Documento> arts = new List<Documento>();
        foreach (KeyValuePair<string, decimal> kv in mov) { Documento ad = new Documento { Id = kv.Key }; ad.Incrementar("resGuias", -kv.Value); ad.HoraServidor("resAtualizadoEm"); arts.Add(ad); }
        if (arts.Count > 0) fs.Gravar("artigos", arts);
        List<string> series = new List<string>();
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.Consultar("series", "guiaId", id, 100)) series.Add(kv.Key);
        if (series.Count > 0) fs.Apagar("series", series);
    }

    // tabela do PHC onde o GuiasAT escreve o estado (campo u_estadoat); "" = ainda nao procurada, "-" = nao existe
    string tabelaEstadoAT = "";
    string EstadoAT(SqlConnection p, string bostamp)
    {
        if (tabelaEstadoAT == "")
        {
            tabelaEstadoAT = "-";
            foreach (string t in new string[] { "bo", "bo2", "bo3" })
                using (SqlCommand c = new SqlCommand("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t AND COLUMN_NAME = 'u_estadoat'", p))
                {
                    c.Parameters.AddWithValue("@t", t);
                    if (Convert.ToInt32(c.ExecuteScalar()) > 0) { tabelaEstadoAT = t; break; }
                }
            Log.Info(tabelaEstadoAT == "-" ? "Campo u_estadoat nao existe (bo/bo2/bo3): o estado do GuiasAT nao passa para a plataforma." : "Estado do GuiasAT lido de " + tabelaEstadoAT + ".u_estadoat.");
        }
        if (tabelaEstadoAT == "-") return "";
        using (SqlCommand c = new SqlCommand("SELECT TOP 1 CAST(u_estadoat AS NVARCHAR(500)) FROM " + tabelaEstadoAT + " WHERE " + tabelaEstadoAT + "stamp = @s", p))
        {
            c.Parameters.AddWithValue("@s", bostamp);
            object r = c.ExecuteScalar();
            return r == null || r == DBNull.Value ? "" : Convert.ToString(r).Trim();
        }
    }

    public int CicloCodigosAT(Firestore fs)
    {
        if (!Producao) return 0;
        int n = 0;
        AguardamCodigo = 0;
        List<KeyValuePair<string, Dictionary<string, object>>> l = fs.Consultar("guias", "estado", "Por comunicar", 30);
        if (l.Count == 0) return 0;
        using (SqlConnection p = Abrir(false))
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in l)
            {
                Dictionary<string, object> g = new Dictionary<string, object>();
                foreach (KeyValuePair<string, object> c in kv.Value) g[c.Key] = FS(c.Value);
                object pt; g.TryGetValue(Campo, out pt);
                Dictionary<string, object> ph = pt as Dictionary<string, object>;
                string bostamp = S(ph, "bostamp");
                if (bostamp == "") continue;
                // anulada no PHC -> anulada na plataforma (so assim: a app nao anula guias ja gravadas no PHC)
                string motivo;
                if (AnuladaPHC(p, bostamp, out motivo))
                {
                    AnularNaPlataforma(fs, kv.Key, g, motivo);
                    Log.Info("Guia " + kv.Key + " (111 n.º " + S(ph, "obrano") + "/" + S(ph, "ano") + ") anulada no PHC -> anulada na plataforma" + (motivo != "" ? " (" + motivo + ")" : "") + ".");
                    n++;
                    continue;
                }
                string codigo = "";
                using (SqlCommand c = new SqlCommand("SELECT TOP 1 bo2.atcodeid FROM bo2 WHERE bo2.bo2stamp = @s", p))
                { c.Parameters.AddWithValue("@s", bostamp); codigo = Convert.ToString(c.ExecuteScalar() ?? "").Trim(); }
                if (codigo == "" || codigo.Equals("TESTE", StringComparison.OrdinalIgnoreCase))
                {
                    AguardamCodigo++;
                    // estado escrito pelo GuiasAT no PHC (ex.: «NAO ENVIADA a AT ...: hora de inicio ja passada»): vai para a guia (estadoAT),
                    // so quando muda, para o escritorio e o tecnico verem porque nao ha codigo
                    string est = EstadoAT(p, bostamp);
                    if (est != S(g, "estadoAT"))
                    {
                        Documento e = new Documento { Id = kv.Key };
                        e.Texto("estadoAT", est); e.Data("estadoATEm", DateTime.Now);
                        fs.Gravar("guias", new List<Documento> { e });
                        if (est != "") Log.Info("Guia " + kv.Key + " (111 n.º " + S(ph, "obrano") + "/" + S(ph, "ano") + "): estado AT «" + est + "»");
                    }
                    continue;
                }
                Documento d = new Documento { Id = kv.Key };
                d.Texto("estado", "Comunicada"); d.Texto("codigoAT", codigo);
                d.Texto("numero", S(ph, "obrano") + "/" + S(ph, "ano"));
                Documento h = new Documento();
                h.Texto("estado", "Comunicada"); h.Texto("de", "Por comunicar"); h.Texto("uid", "ponte"); h.Texto("nome", "PHC / GuiasAT");
                h.Texto("nota", "Codigo AT " + codigo); h.Data("em", DateTime.Now);
                d.Acrescentar("historico", h);
                d.HoraServidor("atualizadoEm"); d.Texto("atualizadoPor", "ponte");
                fs.Gravar("guias", new List<Documento> { d });
                Log.Info("Guia " + kv.Key + " (111 n.º " + S(ph, "obrano") + "/" + S(ph, "ano") + ") comunicada: codigo AT " + codigo);
                n++;
            }
        return n;
    }

    // /producao-verificar: confirma as chaves do PontePHC.ini e a ligação à base de produção, sem escrever nada
    public List<string> VerificarProducao()
    {
        List<string> o = new List<string>();
        o.Add("EscreverProducao=1, BaseProducaoPHC=" + cfg.Get("BaseProducaoPHC", "") + " (= base de leitura " + BaseLeitura + "), DataCorte=" + DataCorte.ToString("yyyy-MM-dd HH:mm") + ": OK");
        using (SqlConnection t = Abrir(true))
        {
            using (SqlCommand c = new SqlCommand("SELECT DB_NAME()", t)) o.Add("Ligado a: " + c.ExecuteScalar());
            using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(obrano), 0) FROM bo WHERE ndos = 114", t)) o.Add("Ultima FO (114): " + c.ExecuteScalar());
            using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(obrano), 0) FROM bo WHERE ndos = 111 AND boano = YEAR(GETDATE())", t)) o.Add("Ultima Guia AC (111) do ano: " + c.ExecuteScalar());
            using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(obrano), 0) FROM bo WHERE ndos = 115 AND boano = YEAR(GETDATE())", t)) o.Add("Ultimo Registo Material AC (115) do ano: " + c.ExecuteScalar());
        }
        if (cfg.Get("ComunicarGuiasTeste", "0") == "1") o.Add("ATENCAO: ComunicarGuiasTeste=1 ainda no PontePHC.ini (na producao e ignorado, mas retire-o).");
        if (cfg.Get("GuiasATSoArpuro", "0") != "1") o.Add("ATENCAO: GuiasATSoArpuro=1 em falta: as guias nao sao gravadas.");
        o.Add("Nada foi escrito.");
        return o;
    }
}

// ---------------------------------------------------------------- Fase 5: compras de material -> Registo de Material AC (115)
// Ao estilo da NetWorker (/fo-modelo 115): cabeçalho com o fornecedor e o documento dele (obranome), linhas com custo e
// desconto, movimento de stock (sl, cm 11 «Reg Mat AC») por linha; referências novas RMAC{aa}-{n.º}-{linha} criadas em st/sa;
// equipamentos com n.º de série na MA (em armazém). Só na base TESTE (como o resto da Fase 5).
partial class EscritaTeste
{
    // Preco: unitario (6 casas: pode vir do total da linha da fatura / qtd); TotalFixo: o total escrito da fatura (manda sobre qtd x preco)
    class LinhaRM
    {
        public string Id = "", Ref = "", Design = "", Unidade = "un"; public decimal Qtd, Preco, Desconto; public decimal? TotalFixo; public bool Nova, ComSerie, SemPreco; public List<string> Series = new List<string>();
        public decimal Liquido { get { return TotalFixo.HasValue && Qtd > 0 ? Math.Round(TotalFixo.Value / Qtd, 6) : Math.Round(Preco * (1 - Desconto / 100m), 6); } }
        public decimal Total { get { return TotalFixo.HasValue ? Math.Round(TotalFixo.Value, 2) : Math.Round(Qtd * Liquido, 2); } }
    }
    // linhas da compra com os valores de privado/valores (sem preço = custo 0)
    List<LinhaRM> LinhasRM(Firestore fs, string id, Dictionary<string, object> r, List<string> avisos)
    {
        Dictionary<string, object> val = null;
        try
        {
            Dictionary<string, Dictionary<string, object>> pv = fs.LerVarios("registos/" + id + "/privado", new List<string> { "valores" });
            if (pv.ContainsKey("valores")) { val = new Dictionary<string, object>(); foreach (KeyValuePair<string, object> kv in pv["valores"]) val[kv.Key] = FS(kv.Value); }
        }
        catch { }
        if (val == null) avisos.Add("Registo sem precos (privado/valores): linhas com custo 0.");
        object vl = null; if (val != null) val.TryGetValue("linhas", out vl);
        Dictionary<string, object> vlin = vl as Dictionary<string, object>;
        List<LinhaRM> linhas = new List<LinhaRM>();
        foreach (Dictionary<string, object> l in L(r, "linhas"))
        {
            Dictionary<string, object> v = vlin != null && vlin.ContainsKey(S(l, "id")) ? vlin[S(l, "id")] as Dictionary<string, object> : null;
            bool sem = v == null || (v.ContainsKey("semPreco") && v["semPreco"] is bool && (bool)v["semPreco"]);
            linhas.Add(new LinhaRM { Id = S(l, "id"), Ref = S(l, "ref"), Design = S(l, "design"), Unidade = S(l, "unidade") != "" ? S(l, "unidade") : "un", Qtd = N(l, "qtd"),
                                     Preco = sem ? 0m : N(v, "preco"), Desconto = sem ? 0m : N(v, "desconto"), TotalFixo = !sem && v.ContainsKey("total") && v["total"] != null ? (decimal?)N(v, "total") : null,
                                     SemPreco = sem, Nova = S(l, "artigoId") == "", ComSerie = l.ContainsKey("comSerie") && l["comSerie"] is bool && (bool)l["comSerie"], Series = Textos(l, "series") });
        }
        return linhas;
    }

    static string StampSa(int armazem, string refa) { return armazem.ToString(CultureInfo.InvariantCulture).PadRight(5) + refa; }

    // Grava o registo na TESTE. Devolve o resumo; em st: bostamp, obrano, ano e «r:<id da linha>» = referência criada.
    List<string> CriarRM(Firestore fs, string id, Dictionary<string, object> r, Dictionary<string, string> st)
    {
        List<string> o = new List<string>(), avisos = new List<string>();
        List<LinhaRM> linhas = LinhasRM(fs, id, r, avisos);
        long fno = (long)N(r, "fornecedorNo");
        if (fno <= 0) long.TryParse(S(r, "fornecedorId"), out fno);
        DateTime data = D(r, "data") ?? DateTime.Today;
        Dictionary<string, object> fl = new Dictionary<string, object>();
        decimal margem = 1.5m;
        decimal.TryParse(cfg.Get("MargemPVP", "1.5").Replace(',', '.'), NumberStyles.Any, CultureInfo.InvariantCulture, out margem);
        using (SqlConnection p = Abrir(false))
        {
            DataTable dt = new DataTable();
            using (SqlCommand c = new SqlCommand("SELECT TOP 1 no, nome, morada, local, codpost, ncont FROM fl WHERE no = @n AND estab = 0", p))
            { c.Parameters.AddWithValue("@n", fno); using (SqlDataAdapter a = new SqlDataAdapter(c)) a.Fill(dt); }
            if (dt.Rows.Count == 0) throw new Exception("O fornecedor " + fno + " nao existe em " + BaseLeitura + ".");
            foreach (DataColumn col in dt.Columns) fl[col.ColumnName] = dt.Rows[0][col] is string ? ((string)dt.Rows[0][col]).Trim() : dt.Rows[0][col];
            foreach (LinhaRM ln in linhas)
                if (!ln.Nova && !LerArtigo(p, ln.Ref).Existe) throw new Exception("A referencia " + ln.Ref + " nao existe no PHC.");
        }
        decimal total = 0m; foreach (LinhaRM ln in linhas) total += ln.Total;
        DateTime agora = DateTime.Now;
        List<string> fora = new List<string>();
        List<string> refsTocadas = new List<string>();
        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction(IsolationLevel.Serializable))
        {
            try
            {
                int boano = data.Year;
                long obrano;
                // a série 115 recomeça no início do ano (as referências RMAC levam o ano e o n.º do registo)
                using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(obrano), 0) + 1 FROM bo WITH (UPDLOCK, HOLDLOCK) WHERE ndos = 115 AND boano = @a", t, tx))
                { c.Parameters.AddWithValue("@a", boano); obrano = Convert.ToInt64(c.ExecuteScalar()); }
                CopiarMestre(t, tx, "fl", "no = @a AND estab = @b", fno, 0);
                string yy = (boano % 100).ToString("00", CultureInfo.InvariantCulture);
                for (int i = 0; i < linhas.Count; i++)
                {
                    LinhaRM ln = linhas[i];
                    if (ln.Nova)
                    {
                        ln.Ref = "RMAC" + yy + "-" + obrano + "-" + (i + 1);
                        st["r:" + ln.Id] = ln.Ref;
                        decimal pvp = Math.Round(ln.Liquido * margem, 2);
                        fora.AddRange(Gravar(t, tx, "st", new Dictionary<string, object>
                        {
                            { "ststamp", NovoStamp() }, { "ref", ln.Ref }, { "design", ln.Design }, { "unidade", ln.Unidade },
                            { "familia", "AR CONDICIONADO" }, { "faminome", "Ar Condicionado" }, { "tabiva", 2 }, { "cpoc", 51 },
                            { "fornecedor", fl["nome"] }, { "fornec", fno },
                            { "epcusto", ln.Liquido }, { "pcusto", ln.Liquido * PTE }, { "epcpond", ln.Liquido }, { "pcpond", ln.Liquido * PTE },
                            { "epcult", ln.Liquido }, { "pcult", ln.Liquido * PTE }, { "epv1", pvp }, { "pv1", pvp * PTE },
                            { "uintr", data.Date }, { "udata", data.Date }, { "noserie", ln.ComSerie },
                            { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                        }));
                        fora.AddRange(Gravar(t, tx, "sa", new Dictionary<string, object>
                        {
                            { "sastamp", StampSa(99, ln.Ref) }, { "ref", ln.Ref }, { "armazem", 99 },
                            { "ousrinis", "PONTE" }, { "ousrdata", agora }, { "usrinis", "PONTE" }, { "usrdata", agora },
                        }));
                    }
                    else
                    {
                        CopiarMestre(t, tx, "st", "ref = @a", ln.Ref, null);
                        CopiarMestre(t, tx, "sa", "ref = @a AND armazem = @b", ln.Ref, 99);
                    }
                    refsTocadas.Add(ln.Ref);
                }
                // stock antes (para ver se o PHC/gatilhos o atualizam com os movimentos sl)
                Dictionary<string, string> antes = StockDe(t, tx, refsTocadas);
                string bostamp = NovoStamp();
                fora.AddRange(Gravar(t, tx, "bo", new Dictionary<string, object>
                {
                    { "bostamp", bostamp }, { "ndos", 115 }, { "nmdos", "Registo Material AC" }, { "obrano", obrano }, { "boano", boano }, { "origem", "BO" },
                    { "dataobra", data.Date }, { "dataopen", data.Date }, { "no", fno }, { "nome", fl["nome"] }, { "morada", fl["morada"] }, { "local", fl["local"] },
                    { "codpost", fl["codpost"] }, { "ncont", fl["ncont"] }, { "obranome", S(r, "documento") }, { "vendedor", 101 }, { "vendnm", "Técnica" },
                    { "etotaldeb", total }, { "esdeb4", total }, { "ebo_2tvall", total }, { "ebo22_bins", total }, { "ebo22_iva", total * 0.23m },
                    { "totaldeb", total * PTE }, { "sdeb4", total * PTE }, { "bo_2tvall", total * PTE }, { "bo22_bins", total * PTE }, { "bo22_iva", total * 0.23m * PTE },
                    { "memissao", "EURO" },
                    { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                }));
                fora.AddRange(Gravar(t, tx, "bo2", new Dictionary<string, object>
                {
                    { "bo2stamp", bostamp }, { "etotalciva", Math.Round(total * 1.23m, 2) }, { "totalciva", Math.Round(total * 1.23m * PTE, 0) },
                    { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                }));
                fora.AddRange(Gravar(t, tx, "bo3", new Dictionary<string, object>
                {
                    { "bo3stamp", bostamp }, { "synceyepeak", 1 },
                    { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                }));
                int ordem = 0;
                foreach (LinhaRM ln in linhas)
                {
                    ordem += 100;
                    string bistamp = NovoStamp();
                    fora.AddRange(Gravar(t, tx, "bi", new Dictionary<string, object>
                    {
                        { "bistamp", bistamp }, { "bostamp", bostamp }, { "ndos", 115 }, { "nmdos", "Registo Material AC" }, { "obrano", obrano }, { "lordem", ordem },
                        { "ref", ln.Ref }, { "design", ln.Design }, { "unidade", ln.Unidade }, { "qtt", ln.Qtd },
                        { "iva", 23 }, { "tabiva", 2 }, { "txiva", 23 }, { "armazem", 99 }, { "stipo", 4 }, { "cpoc", 51 },
                        { "no", fno }, { "nome", fl["nome"] }, { "efornecedor", fl["nome"] }, { "efornec", fno },
                        { "edebito", ln.Preco }, { "debito", ln.Preco * PTE }, { "desconto", ln.Desconto },
                        { "ettdeb", ln.Total }, { "ttdeb", ln.Total * PTE }, { "eslvu", ln.Liquido }, { "slvu", ln.Liquido * PTE }, { "esltt", ln.Total }, { "sltt", ln.Total * PTE },
                        { "epcusto", ln.Liquido }, { "pcusto", ln.Liquido * PTE },
                        { "dataobra", data.Date }, { "rdata", data.Date },
                        { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                    }));
                    fora.AddRange(Gravar(t, tx, "bi2", new Dictionary<string, object> { { "bi2stamp", bistamp }, { "bostamp", bostamp }, { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "usrinis", "PONTE" }, { "usrdata", agora.Date } }));
                    // movimento de stock (entrada no armazém 99), como a NetWorker: slstamp = bistamp.
                    // Na ARPURO um gatilho da base já cria o movimento ao gravar a linha: nesse caso não se cria outro.
                    bool slJa;
                    using (SqlCommand q = new SqlCommand("SELECT COUNT(*) FROM sl WHERE slstamp = @s", t, tx))
                    {
                        q.Parameters.AddWithValue("@s", bistamp);
                        slJa = Convert.ToInt32(q.ExecuteScalar(), CultureInfo.InvariantCulture) > 0;
                    }
                    if (slJa) { if (!avisos.Contains("movimento de stock criado pela propria base (gatilho)")) avisos.Add("movimento de stock criado pela propria base (gatilho)"); }
                    else fora.AddRange(Gravar(t, tx, "sl", new Dictionary<string, object>
                    {
                        { "slstamp", bistamp }, { "bistamp", bistamp }, { "ref", ln.Ref }, { "design", ln.Design }, { "datalc", data.Date },
                        { "cm", 11 }, { "cmdesc", "Reg Mat AC" }, { "origem", "BO" }, { "armazem", 99 }, { "adoc", obrano.ToString(CultureInfo.InvariantCulture) },
                        { "qtt", ln.Qtd }, { "evu", ln.Liquido }, { "vu", ln.Liquido * PTE }, { "ett", ln.Total }, { "tt", ln.Total * PTE },
                        { "nome", fl["nome"] }, { "frcl", fno }, { "cpoc", 51 }, { "evaliva", ln.Total * 0.23m }, { "valiva", ln.Total * 0.23m * PTE },
                        { "ousrinis", "PONTE" }, { "ousrdata", agora.Date }, { "ousrhora", HoraMin(agora) }, { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                    }));
                    // equipamentos com n.º de série: ficam na MA, em armazém (casa 1, armazém 99)
                    foreach (string sr in ln.Series)
                        fora.AddRange(Gravar(t, tx, "ma", new Dictionary<string, object>
                        {
                            { "mastamp", NovoStamp() }, { "serie", sr }, { "ref", ln.Ref }, { "design", ln.Design }, { "casa", 1 }, { "noarm", 99 },
                            { "flno", fno }, { "flnome", fl["nome"] }, { "flnmdoc", "Registo Material AC" }, { "fladoc", S(r, "documento") }, { "fldata", data.Date },
                            { "ousrinis", "PONTE" }, { "ousrdata", agora }, { "usrinis", "PONTE" }, { "usrdata", agora },
                        }));
                }
                Dictionary<string, string> depois = StockDe(t, tx, refsTocadas);
                tx.Commit();
                st["bostamp"] = bostamp; st["obrano"] = obrano.ToString(CultureInfo.InvariantCulture); st["ano"] = boano.ToString(CultureInfo.InvariantCulture);
                o.Add("Criado em " + BaseTeste + ": Registo Material AC n.º " + obrano + "/" + boano + " (compra " + id + ") · " + fl["nome"] + " · " + S(r, "documento"));
                foreach (LinhaRM ln in linhas)
                    o.Add("   " + ln.Ref + (ln.Nova ? " (NOVA)" : "") + " · " + ln.Design + " · " + ln.Qtd.ToString("0.###", CultureInfo.InvariantCulture) + " " + ln.Unidade + " x " +
                          ln.Preco.ToString("0.00##", CultureInfo.InvariantCulture) + (ln.Desconto != 0 ? " -" + ln.Desconto.ToString("0.##", CultureInfo.InvariantCulture) + "%" : "") +
                          " = " + ln.Total.ToString("0.00", CultureInfo.InvariantCulture) + (ln.Series.Count > 0 ? " · series " + string.Join(", ", ln.Series.ToArray()) : "") +
                          " · stock " + (antes.ContainsKey(ln.Ref) ? antes[ln.Ref] : "?") + " -> " + (depois.ContainsKey(ln.Ref) ? depois[ln.Ref] : "?"));
                o.Add("Total " + total.ToString("0.00", CultureInfo.InvariantCulture) + " EUR s/IVA.");
                if (fora.Count > 0) o.Add("Campos que nao existem nesta base (ignorados): " + string.Join(", ", fora.ToArray()));
                foreach (string a in avisos) o.Add("AVISO: " + a);
            }
            catch { tx.Rollback(); throw; }
        }
        return o;
    }

    static Dictionary<string, string> StockDe(SqlConnection t, SqlTransaction tx, List<string> refs)
    {
        Dictionary<string, string> r = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string refa in refs)
            using (SqlCommand c = new SqlCommand("SELECT (SELECT TOP 1 stock FROM st WHERE ref = @r), (SELECT TOP 1 stock FROM sa WHERE ref = @r AND armazem = 99)", t, tx))
            {
                c.Parameters.AddWithValue("@r", refa);
                using (SqlDataReader x = c.ExecuteReader())
                    if (x.Read()) r[refa] = "st " + (x[0] is DBNull ? "-" : Convert.ToDecimal(x[0]).ToString("0.###", CultureInfo.InvariantCulture)) + " / sa " + (x[1] is DBNull ? "-" : Convert.ToDecimal(x[1]).ToString("0.###", CultureInfo.InvariantCulture));
            }
        return r;
    }

    // /teste-escrever-rm ID: grava na TESTE a compra ID da plataforma (nada muda no Firebase)
    public List<string> EscreverRM(Firestore fs, string id)
    {
        Dictionary<string, string> st = new Dictionary<string, string>();
        List<string> o = CriarRM(fs, id, LerDoc(fs, "registos", id), st);
        o.Add("Confira no PHC (empresa " + BaseTeste + ") o registo, o stock e as referencias novas. Para apagar o documento: /teste-apagar 115 " + st["obrano"] + " " + st["ano"] + " (as referencias novas e o stock ficam).");
        return o;
    }

    // escrita automática na TESTE (com EscreverTeste=1): compras novas «Por gravar» -> 115. Resultado em registos.phcTeste.
    public int CicloRegistosTeste(Firestore fs)
    {
        string fMarca = FicheiroMarca("estado_escrita_teste_registos.txt");
        DateTime desde = Desde(fMarca);
        List<KeyValuePair<string, Dictionary<string, object>>> l = fs.ConsultarDesde("registos", "criadoEm", desde, 20);
        l.AddRange(ParaRepetir(fs, "registos", "Por gravar", l));
        int n = 0;
        DateTime marca = desde;
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in l)
        {
            Dictionary<string, object> r = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> c in kv.Value) r[c.Key] = FS(c.Value);
            DateTime? cr = D(r, "criadoEm");
            if (cr.HasValue && cr.Value.ToUniversalTime() > marca) marca = cr.Value.ToUniversalTime();
            if (S(r, "estado") != "Por gravar") continue;
            if (Producao && (cr ?? DateTime.MinValue) < DataCorte) continue;
            object pt; r.TryGetValue(Campo, out pt);
            if (S(pt as Dictionary<string, object>, "bostamp") != "") continue;
            Documento d = new Documento { Id = kv.Key };
            Documento m = new Documento();
            try
            {
                Dictionary<string, string> st = new Dictionary<string, string>();
                CriarRM(fs, kv.Key, r, st);
                m.Texto("bostamp", st["bostamp"]); m.Inteiro("obrano", long.Parse(st["obrano"], CultureInfo.InvariantCulture)); m.Inteiro("ano", long.Parse(st["ano"], CultureInfo.InvariantCulture));
                Documento refs = new Documento();
                foreach (KeyValuePair<string, string> s in st) if (s.Key.StartsWith("r:")) refs.Texto(s.Key.Substring(2), s.Value);
                m.Mapa("refs", refs);
                m.Texto("base", BaseAlvo); m.Data("em", DateTime.Now); m.Texto("erro", "");
                if (Producao) { d.Texto("estado", "Gravado"); d.HoraServidor("atualizadoEm"); d.Texto("atualizadoPor", "ponte"); }
                if (S(r, "precosPendentes") != "") d.Texto("precosPendentes", "");
                Log.Info("Escrita " + Rotulo + ": compra " + kv.Key + " -> Registo Material AC n.º " + st["obrano"] + "/" + st["ano"]);
                n++;
            }
            catch (Exception e)
            {
                m.Texto("base", BaseAlvo); m.Data("em", DateTime.Now); m.Texto("erro", e.Message);
                Log.Erro("Escrita " + Rotulo + " da compra " + kv.Key + ": " + e.Message);
            }
            d.Mapa(Campo, m);
            fs.Gravar("registos", new List<Documento> { d });
        }
        File.WriteAllText(fMarca, marca.ToString("o", CultureInfo.InvariantCulture));
        n += CicloPrecosRM(fs);
        return n;
    }

    // Preços acertados depois pelo Master (guia do fornecedor não valorizada -> chegou a fatura): registos com precosPendentes='sim'.
    // Já gravados no PHC: atualiza as linhas (bi), o movimento de stock (sl), os totais (bo/bo2) e, nas referências novas deste
    // registo, o custo e o PVP (st). Ainda por gravar: nada a fazer (a gravação lê os preços atuais).
    public int CicloPrecosRM(Firestore fs)
    {
        int n = 0;
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.Consultar("registos", "precosPendentes", "sim", 10))
        {
            Dictionary<string, object> r = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> c in kv.Value) r[c.Key] = FS(c.Value);
            object pt; r.TryGetValue(Campo, out pt);
            Dictionary<string, object> ph = pt as Dictionary<string, object>;
            string bostamp = S(ph, "bostamp");
            Documento d = new Documento { Id = kv.Key };
            if (bostamp == "" || S(r, "estado") == "Anulado") { if (S(r, "estado") != "Por gravar" || bostamp == "") { d.Texto("precosPendentes", ""); fs.Gravar("registos", new List<Documento> { d }); } continue; }
            Documento m = new Documento();
            try
            {
                string res = AtualizarPrecosRM(fs, kv.Key, r, bostamp);
                m.Data("precosEm", DateTime.Now); m.Texto("precosErro", "");
                Log.Info("Escrita " + Rotulo + ": compra " + kv.Key + " (RM " + S(ph, "obrano") + "/" + S(ph, "ano") + ") precos atualizados no PHC: " + res);
                d.Texto("precosPendentes", "");
                n++;
            }
            catch (Exception e)
            {
                m.Data("precosEm", DateTime.Now); m.Texto("precosErro", e.Message);
                d.Texto("precosPendentes", "erro");
                Log.Erro("Escrita " + Rotulo + ": precos da compra " + kv.Key + ": " + e.Message);
            }
            d.MapaParcial(Campo, m);   // só phc.precosEm e phc.precosErro: o resto do mapa fica
            fs.Gravar("registos", new List<Documento> { d });
        }
        return n;
    }

    string AtualizarPrecosRM(Firestore fs, string id, Dictionary<string, object> r, string bostamp)
    {
        List<string> avisos = new List<string>();
        List<LinhaRM> linhas = LinhasRM(fs, id, r, avisos);
        decimal margem = 1.5m;
        decimal.TryParse(cfg.Get("MargemPVP", "1.5").Replace(',', '.'), NumberStyles.Any, CultureInfo.InvariantCulture, out margem);
        decimal total = 0m; foreach (LinhaRM ln in linhas) total += ln.Total;
        List<string> fora = new List<string>();
        int alteradas = 0;
        DateTime agora = DateTime.Now;
        using (SqlConnection t = Abrir(true))
        using (SqlTransaction tx = t.BeginTransaction(IsolationLevel.Serializable))
        {
            try
            {
                long obrano = 0;
                using (SqlCommand c = new SqlCommand("SELECT obrano FROM bo WHERE bostamp = @b AND ndos = 115", t, tx))
                { c.Parameters.AddWithValue("@b", bostamp); object o = c.ExecuteScalar(); if (o == null) throw new Exception("o registo ja nao existe no PHC (115)."); obrano = Convert.ToInt64(o); }
                for (int i = 0; i < linhas.Count; i++)
                {
                    LinhaRM ln = linhas[i];
                    string bistamp = "", refa = "";
                    // as linhas foram gravadas por esta ordem: lordem 100, 200, ...
                    using (SqlCommand c = new SqlCommand("SELECT TOP 1 bistamp, ref FROM bi WHERE bostamp = @b AND lordem = @o", t, tx))
                    {
                        c.Parameters.AddWithValue("@b", bostamp); c.Parameters.AddWithValue("@o", (i + 1) * 100);
                        using (SqlDataReader x = c.ExecuteReader()) if (x.Read()) { bistamp = Convert.ToString(x[0]).Trim(); refa = Convert.ToString(x[1]).Trim(); }
                    }
                    if (bistamp == "") throw new Exception("linha " + (i + 1) + " (" + (ln.Ref != "" ? ln.Ref : ln.Design) + ") nao encontrada no RM " + obrano + ": foi alterado no PHC?");
                    if (!ln.Nova && !refa.Equals(ln.Ref, StringComparison.OrdinalIgnoreCase)) throw new Exception("a linha " + (i + 1) + " do RM " + obrano + " tem a referencia " + refa + " (esperada " + ln.Ref + "): foi alterado no PHC?");
                    Atualizar(t, tx, "bi", "bistamp", bistamp, new Dictionary<string, object>
                    {
                        { "edebito", ln.SemPreco ? 0m : (ln.TotalFixo.HasValue ? ln.Liquido : ln.Preco) }, { "debito", (ln.SemPreco ? 0m : (ln.TotalFixo.HasValue ? ln.Liquido : ln.Preco)) * PTE },
                        { "desconto", ln.TotalFixo.HasValue ? 0m : ln.Desconto },
                        { "ettdeb", ln.Total }, { "ttdeb", ln.Total * PTE }, { "eslvu", ln.Liquido }, { "slvu", ln.Liquido * PTE }, { "esltt", ln.Total }, { "sltt", ln.Total * PTE },
                        { "epcusto", ln.Liquido }, { "pcusto", ln.Liquido * PTE },
                        { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                    }, fora);
                    Atualizar(t, tx, "sl", "slstamp", bistamp, new Dictionary<string, object>
                    {
                        { "evu", ln.Liquido }, { "vu", ln.Liquido * PTE }, { "ett", ln.Total }, { "tt", ln.Total * PTE }, { "evaliva", ln.Total * 0.23m }, { "valiva", ln.Total * 0.23m * PTE },
                        { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                    }, fora);
                    // referência criada por este registo (RMACaa-n.º-linha): custo e PVP acompanham o preço
                    if (ln.Nova && refa.StartsWith("RMAC", StringComparison.OrdinalIgnoreCase) && refa.EndsWith("-" + obrano + "-" + (i + 1)))
                    {
                        decimal pvp = Math.Round(ln.Liquido * margem, 2);
                        Atualizar(t, tx, "st", "ref", refa, new Dictionary<string, object>
                        {
                            { "epcusto", ln.Liquido }, { "pcusto", ln.Liquido * PTE }, { "epcpond", ln.Liquido }, { "pcpond", ln.Liquido * PTE },
                            { "epcult", ln.Liquido }, { "pcult", ln.Liquido * PTE }, { "epv1", pvp }, { "pv1", pvp * PTE },
                            { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                        }, fora);
                    }
                    alteradas++;
                }
                Atualizar(t, tx, "bo", "bostamp", bostamp, new Dictionary<string, object>
                {
                    { "etotaldeb", total }, { "esdeb4", total }, { "ebo_2tvall", total }, { "ebo22_bins", total }, { "ebo22_iva", total * 0.23m },
                    { "totaldeb", total * PTE }, { "sdeb4", total * PTE }, { "bo_2tvall", total * PTE }, { "bo22_bins", total * PTE }, { "bo22_iva", total * 0.23m * PTE },
                    { "usrinis", "PONTE" }, { "usrdata", agora.Date }, { "usrhora", HoraMin(agora) },
                }, fora);
                Atualizar(t, tx, "bo2", "bo2stamp", bostamp, new Dictionary<string, object> { { "etotalciva", Math.Round(total * 1.23m, 2) }, { "totalciva", Math.Round(total * 1.23m * PTE, 0) } }, fora);
                tx.Commit();
            }
            catch { tx.Rollback(); throw; }
        }
        return alteradas + " linhas, total " + total.ToString("0.00", CultureInfo.InvariantCulture) + " EUR s/IVA" + (fora.Count > 0 ? " (campos inexistentes: " + string.Join(", ", fora.ToArray()) + ")" : "");
    }
}

class PhcSql : IFonteClientes, IFonteFolhas, IFonteArtigos
{
    Config cfg;
    HashSet<string> colunas;

    public PhcSql(Config c) { cfg = c; }
    // dos n.º indicados (FO 114), os que estão fechados (faturados) no PHC: devolve ano * 1 000 000 + n.º
    public HashSet<long> FOsFechadas(List<long> numeros)
    {
        HashSet<long> r = new HashSet<long>();
        int serie = cfg.GetInt("SerieFolhas", 114);
        using (SqlConnection cn = Abrir())
            for (int i = 0; i < numeros.Count; i += 500)
            {
                List<string> parte = new List<string>();
                foreach (long n in numeros.GetRange(i, Math.Min(500, numeros.Count - i))) parte.Add(n.ToString(CultureInfo.InvariantCulture));
                using (SqlCommand c = new SqlCommand("SELECT obrano, boano FROM bo WITH (NOLOCK) WHERE ndos = @n AND fechada = 1 AND obrano IN (" + string.Join(",", parte.ToArray()) + ")", cn))
                {
                    c.Parameters.AddWithValue("@n", serie);
                    // chave = ano * 1 000 000 + n.º (o mesmo n.º noutro ano é outra FO)
                    using (SqlDataReader x = c.ExecuteReader()) while (x.Read()) r.Add(Convert.ToInt64(x[1]) * 1000000L + Convert.ToInt64(x[0]));
                }
            }
        return r;
    }

    SqlConnection Abrir()
    {
        SqlConnectionStringBuilder b = new SqlConnectionStringBuilder(
            cfg.Get("SqlLigacao", "Data Source=.;Initial Catalog=ARPURO;Integrated Security=True"));
        string senha = cfg.GetSegredo("SqlSenha");
        if (senha != "") { b.IntegratedSecurity = false; b.UserID = cfg.Get("SqlUtilizador", "sa"); b.Password = senha; }
        b.ApplicationName = "PontePHC";
        b.ConnectTimeout = 15;
        SqlConnection cn = new SqlConnection(b.ConnectionString);
        cn.Open();
        return cn;
    }

    // /reservas-fo: linhas das FO abertas por origem (NetWorker ou PHC), armazém, serviço e «rescli» — só leitura
    // /reservas REF: de onde vem o reservado do PHC (FO 114 abertas) e o material em guias 111 abertas — sem as linhas da ponte
    public List<string> DetalheReservasPHC(string refa)
    {
        List<string> o = new List<string>();
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand(
            "SELECT bo.ndos, bo.obrano, bo.boano, bo.dataobra, bo.nome, bi.qtt, ISNULL(bi.qtt2, 0) AS qtt2, bi.ousrinis FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp " +
            "WHERE bi.ref = @r AND bi.armazem = @a AND bo.fechada = 0 AND (bo.ndos = 114 OR (bo.ndos = 111 AND bo.dataobra >= @dg)) ORDER BY bo.ndos, bo.dataobra", cn))
        {
            c.Parameters.AddWithValue("@r", refa);
            c.Parameters.AddWithValue("@a", ArmazemAC);
            c.Parameters.AddWithValue("@dg", DateTime.Today.AddDays(-cfg.GetInt("GuiasDiasAbertas", 30)));
            decimal fo = 0, gu = 0;
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read())
                {
                    bool ponte = Convert.ToString(r["ousrinis"]).Trim().ToUpperInvariant() == "PONTE";
                    decimal q = Convert.ToDecimal(r["qtt"]), q2 = Convert.ToDecimal(r["qtt2"]);
                    bool eFo = Convert.ToInt32(r["ndos"]) == 114;
                    decimal conta = ponte ? 0 : (eFo ? q : Math.Max(0, q - q2));
                    if (eFo) fo += conta; else gu += conta;
                    o.Add("  " + (eFo ? "FO " : "Guia 111 ") + r["obrano"] + "/" + r["boano"] + " · " + Convert.ToDateTime(r["dataobra"]).ToString("dd-MM-yyyy") + " · " + Convert.ToString(r["nome"]).Trim() +
                          " · qtd " + q.ToString("0.###", CultureInfo.InvariantCulture) + (eFo ? "" : " (ja na FO " + q2.ToString("0.###", CultureInfo.InvariantCulture) + ")") +
                          (ponte ? " · linha da ponte (conta na plataforma, nao aqui)" : " · conta " + conta.ToString("0.###", CultureInfo.InvariantCulture)));
                }
            o.Insert(0, "PHC: reservado em FO abertas = " + fo.ToString("0.###", CultureInfo.InvariantCulture) + "; em guias 111 abertas (ultimos " + cfg.GetInt("GuiasDiasAbertas", 30) + " dias) = " + gu.ToString("0.###", CultureInfo.InvariantCulture));
        }
        return o;
    }

    public List<string> ReservasFO()
    {
        List<string> o = new List<string>();
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand(
            "SELECT CASE WHEN bi.bistamp LIKE 'NW%' THEN 'NetWorker' ELSE 'PHC/outro' END AS origem, bi.armazem, bi.stns, bi.rescli, COUNT(*) AS n, SUM(bi.qtt) AS q " +
            "FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp " +
            "WHERE bo.ndos = @n AND bo.fechada = 0 AND LTRIM(RTRIM(bi.ref)) <> '' " +
            "GROUP BY CASE WHEN bi.bistamp LIKE 'NW%' THEN 'NetWorker' ELSE 'PHC/outro' END, bi.armazem, bi.stns, bi.rescli ORDER BY 1, 2, 3, 4", cn))
        {
            c.Parameters.AddWithValue("@n", cfg.GetInt("SerieFolhas", 114));
            o.Add("Linhas com artigo das FO abertas (serie " + cfg.GetInt("SerieFolhas", 114) + "):");
            o.Add("origem | armazem | servico | reservada (rescli) | linhas | quantidade");
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read())
                    o.Add(r["origem"] + " | " + r["armazem"] + " | " + (Convert.ToBoolean(r["stns"]) ? "sim" : "nao") + " | " + (Convert.ToBoolean(r["rescli"]) ? "SIM" : "nao") + " | " + r["n"] + " | " + Convert.ToDecimal(r["q"]).ToString("0.###", CultureInfo.InvariantCulture));
        }
        return o;
    }

    // Usa so as colunas que existem nesta versao do PHC.
    HashSet<string> Colunas(SqlConnection cn)
    {
        if (colunas != null) return colunas;
        HashSet<string> h = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        using (SqlCommand c = new SqlCommand("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'cl'", cn))
        using (SqlDataReader r = c.ExecuteReader())
            while (r.Read()) h.Add(r.GetString(0));
        foreach (string obr in new string[] { "no", "estab", "nome", "ncont", "usrdata", "usrhora" })
            if (!h.Contains(obr)) throw new Exception("A tabela cl do PHC nao tem a coluna " + obr + ".");
        colunas = h;
        return h;
    }

    string Opcional(string col) { return colunas.Contains(col) ? "cl." + col : "''"; }

    // Data de arranque da sincronizacao: inativos alterados depois dela sao enviados (ficam ativo=false na plataforma).
    public DateTime Inicio = DateTime.Today;

    // Lista de numeros inteiros (series) a partir da configuracao; ignora tudo o que nao for numero.
    string Series(string chave)
    {
        List<string> l = new List<string>();
        foreach (string x in cfg.Get(chave, "").Split(','))
        {
            int n;
            if (int.TryParse(x.Trim(), out n)) l.Add(n.ToString());
        }
        return string.Join(",", l.ToArray());
    }

    // Subconsulta com os numeros de cliente que tem documentos das series configuradas (null se nao houver series).
    string ClientesComDocumentos(string desdeSql)
    {
        List<string> partes = new List<string>();
        string sf = Series("SeriesFaturas"), sd = Series("SeriesDossiers");
        if (sf != "") partes.Add("SELECT ft.no FROM ft WITH (NOLOCK) WHERE ft.ndoc IN (" + sf + ")" + (desdeSql != null ? " AND ft.fdata >= " + desdeSql : ""));
        if (sd != "") partes.Add("SELECT bo.no FROM bo WITH (NOLOCK) WHERE bo.ndos IN (" + sd + ")" + (desdeSql != null ? " AND bo.dataobra >= " + desdeSql : ""));
        return partes.Count == 0 ? null : string.Join(" UNION ", partes.ToArray());
    }

    string DocumentosDesde()
    {
        DateTime d;
        if (DateTime.TryParseExact(cfg.Get("DocumentosDesde", ""), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out d))
            return "'" + d.ToString("yyyyMMdd") + "'";
        return null;
    }

    string Filtro()
    {
        string f = " " + cfg.Get("ClientesFiltro", "") + " ";
        string docs = ClientesComDocumentos(DocumentosDesde());
        if (docs != null)
            f += "AND (cl.no IN (" + docs + ")" +
                 (cfg.GetBool("IncluirNovosClientes", true) && colunas != null && colunas.Contains("ousrdata")
                    ? " OR cl.ousrdata >= '" + Inicio.ToString("yyyyMMdd") + "'" : "") + ") ";
        if (cfg.GetBool("IgnorarInativos", true) && colunas != null && colunas.Contains("inactivo"))
            f += "AND (cl.inactivo = 0 OR cl.usrdata >= '" + Inicio.ToString("yyyyMMdd") + "') ";
        return f;
    }

    public int Total()
    {
        using (SqlConnection cn = Abrir())
        {
            Colunas(cn);
            using (SqlCommand c = new SqlCommand("SELECT COUNT(*) FROM cl WITH (NOLOCK) WHERE 1 = 1" + Filtro(), cn))
                return Convert.ToInt32(c.ExecuteScalar());
        }
    }

    string Campos()
    {
        return "cl.no, cl.estab, cl.nome, cl.ncont, " +
            Opcional("morada") + " AS morada, " + Opcional("local") + " AS local, " + Opcional("codpost") + " AS codpost, " +
            Opcional("telefone") + " AS telefone, " + Opcional("tlmvl") + " AS tlmvl, " + Opcional("email") + " AS email, " +
            Opcional("contacto") + " AS contacto, " + Opcional("c3tacto") + " AS c3tacto, " + Opcional("c3tele") + " AS c3tele, " + Opcional("c3email") + " AS c3email, " +
            (colunas.Contains("inactivo") ? "cl.inactivo" : "0") + " AS inactivo, " +
            "cl.usrdata, cl.usrhora";
    }

    // estabelecimentos (estab > 0) ativos dos clientes que a plataforma recebe (para os enviar todos de uma vez)
    public List<ClientePHC> Estabelecimentos()
    {
        List<ClientePHC> l = new List<ClientePHC>();
        using (SqlConnection cn = Abrir())
        {
            Colunas(cn);
            string sql = "SELECT " + Campos() + " FROM cl WITH (NOLOCK) WHERE cl.estab > 0 " +
                         (colunas.Contains("inactivo") ? "AND cl.inactivo = 0 " : "") + Filtro() + " ORDER BY cl.no, cl.estab";
            using (SqlCommand c = new SqlCommand(sql, cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) l.Add(Ler(r));
        }
        return l;
    }

    public List<ClientePHC> ComDocumentosRecentes(DateTime desde, HashSet<long> jaEnviados, int max)
    {
        List<ClientePHC> l = new List<ClientePHC>();
        using (SqlConnection cn = Abrir())
        {
            Colunas(cn);
            string docs = ClientesComDocumentos("@desde");
            if (docs == null) return l;
            string sql = "SELECT " + Campos() + " FROM cl WITH (NOLOCK) WHERE cl.estab = 0 " +
                         (colunas.Contains("inactivo") ? "AND cl.inactivo = 0 " : "") +
                         "AND cl.no IN (" + docs + ") " + cfg.Get("ClientesFiltro", "") + " ORDER BY cl.no";
            using (SqlCommand c = new SqlCommand(sql, cn))
            {
                c.Parameters.AddWithValue("@desde", desde);
                using (SqlDataReader r = c.ExecuteReader())
                    while (r.Read() && l.Count < max)
                    {
                        ClientePHC x = Ler(r);
                        if (!jaEnviados.Contains(x.No)) l.Add(x);
                    }
            }
        }
        return l;
    }

    // Diagnostico: series de faturas (td) e de dossiers internos (ts), com n.o de documentos e ultima data.
    public List<string> ListaSeries()
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            l.Add("FATURAS E OUTROS DOCUMENTOS DE FATURACAO (SeriesFaturas)");
            using (SqlCommand c = new SqlCommand("SELECT td.ndoc, td.nmdoc, (SELECT COUNT(*) FROM ft WITH (NOLOCK) WHERE ft.ndoc = td.ndoc) AS n, " +
                "(SELECT MAX(ft.fdata) FROM ft WITH (NOLOCK) WHERE ft.ndoc = td.ndoc) AS u FROM td WITH (NOLOCK) ORDER BY td.ndoc", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) l.Add(Linha(r));
            l.Add("");
            l.Add("DOSSIERS INTERNOS (SeriesDossiers)");
            using (SqlCommand c = new SqlCommand("SELECT ts.ndos, ts.nmdos, (SELECT COUNT(*) FROM bo WITH (NOLOCK) WHERE bo.ndos = ts.ndos) AS n, " +
                "(SELECT MAX(bo.dataobra) FROM bo WITH (NOLOCK) WHERE bo.ndos = ts.ndos) AS u FROM ts WITH (NOLOCK) ORDER BY ts.ndos", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) l.Add(Linha(r));
        }
        return l;
    }

    HashSet<string> colunasBo;

    string Bo(SqlConnection cn, string col)
    {
        if (colunasBo == null)
        {
            colunasBo = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (SqlCommand c = new SqlCommand("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'bo'", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) colunasBo.Add(r.GetString(0));
        }
        return colunasBo.Contains(col) ? "bo." + col : "''";
    }

    // /fo: lê só uma FO (n.º e ano) em vez das seguintes à marca
    public long SoNumero; public int SoAno;

    public List<FolhaPHC> FolhasSeguintes(Marca m, int max)
    {
        List<FolhaPHC> l = new List<FolhaPHC>();
        int ndos = cfg.GetInt("SerieFolhas", 114);
        using (SqlConnection cn = Abrir())
        {
            Colunas(cn);
            DateTime desde;
            string filtroData = DateTime.TryParseExact(cfg.Get("FolhasDesde", ""), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out desde)
                ? " AND bo.dataobra >= '" + desde.ToString("yyyyMMdd") + "'" : "";
            string sql = "SELECT TOP (@max) bo.bostamp, bo.obrano, bo.boano, bo.dataobra, bo.no, ISNULL(bo.estab, 0) AS estab, bo.nome, bo.ncont, bo.morada, bo.local, bo.codpost, " +
                Bo(cn, "tecnnm") + " AS tecnnm, " + Bo(cn, "trab1") + " AS trab1, " + Bo(cn, "trab5") + " AS trab5, " + Bo(cn, "tabela1") + " AS tabela1, " +
                Bo(cn, "u_davaria") + " AS u_davaria, " + (colunasBo.Contains("dataopen") ? "bo.dataopen" : "bo.dataobra") + " AS dataopen, " + (colunasBo.Contains("fechada") ? "bo.fechada" : "0") + " AS fechada, " +
                Bo(cn, "tabela2") + " AS tabela2, " + (colunasBo.Contains("etotaldeb") ? "bo.etotaldeb" : "0") + " AS etotaldeb, " +
                "CAST(" + Bo(cn, "u_dinterve") + " AS NVARCHAR(4000)) AS u_dinterve, CAST(" + Bo(cn, "obstab2") + " AS NVARCHAR(4000)) AS obstab2, " + Bo(cn, "obranome") + " AS obranome, " +
                "ISNULL(bo2.contacto, '') AS b2contacto, ISNULL(bo2.telefone, '') AS b2telefone, ISNULL(bo2.email, '') AS b2email, " +
                "ISNULL(bo2.morada, '') AS b2morada, ISNULL(bo2.local, '') AS b2local, ISNULL(bo2.codpost, '') AS b2codpost, " + (ColunaExiste(cn, "bo2", "u_resnego") ? "ISNULL(CAST(bo2.u_resnego AS NVARCHAR(200)), '')" : "''") + " AS b2resnego, " +
                "bo.ousrdata, bo.ousrinis, bo.usrdata, bo.usrhora, ISNULL(bo2.xpdhora, '') AS xpdhora, " +
                "ISNULL(cl." + (colunas.Contains("telefone") ? "telefone" : "nome") + ", '') AS telefone, ISNULL(cl." + (colunas.Contains("tlmvl") ? "tlmvl" : "nome") + ", '') AS tlmvl, " +
                (colunas.Contains("c3tacto") ? "ISNULL(cl.c3tacto, '')" : "''") + " AS c3tacto, " + (colunas.Contains("c3tele") ? "ISNULL(cl.c3tele, '')" : "''") + " AS c3tele, " +
                (colunas.Contains("email") ? "ISNULL(cl.email, '')" : "''") + " AS clemail, " + (colunas.Contains("c3email") ? "ISNULL(CAST(cl.c3email AS NVARCHAR(500)), '')" : "''") + " AS c3email " +
                "FROM bo WITH (NOLOCK) LEFT JOIN bo2 WITH (NOLOCK) ON bo2.bo2stamp = bo.bostamp " +
                "LEFT JOIN cl WITH (NOLOCK) ON cl.no = bo.no AND cl.estab = ISNULL(bo.estab, 0) " +
                "WHERE bo.ndos = @ndos" + (SoNumero > 0 ? " AND bo.obrano = " + SoNumero + " AND bo.boano = " + SoAno + " " :
                filtroData + " AND (bo.usrdata > @d OR (bo.usrdata = @d AND bo.usrhora > @h) " +
                "OR (bo.usrdata = @d AND bo.usrhora = @h AND (bo.boano * 10000000 + bo.obrano) > @no)) ") +
                "ORDER BY bo.usrdata, bo.usrhora, bo.boano, bo.obrano";
            using (SqlCommand c = new SqlCommand(sql, cn))
            {
                c.Parameters.AddWithValue("@max", max);
                c.Parameters.AddWithValue("@ndos", ndos);
                c.Parameters.AddWithValue("@d", m.Data);
                c.Parameters.AddWithValue("@h", m.Hora);
                c.Parameters.AddWithValue("@no", m.No);
                using (SqlDataReader r = c.ExecuteReader())
                    while (r.Read())
                    {
                        FolhaPHC x = new FolhaPHC();
                        x.Stamp = S(r, "bostamp"); x.Numero = Convert.ToInt64(r["obrano"]); x.Ano = Convert.ToInt32(r["boano"]);
                        x.Data = r["dataobra"] == DBNull.Value ? new DateTime(1900, 1, 1) : Convert.ToDateTime(r["dataobra"]).Date;
                        x.Hora = S(r, "xpdhora"); x.ClienteNo = Convert.ToInt64(r["no"]); x.ClienteEstab = Convert.ToInt32(r["estab"]);
                        if (r["dataopen"] != DBNull.Value) x.Marcacao = Convert.ToDateTime(r["dataopen"]).Date;
                        x.Nome = S(r, "nome"); x.Ncont = S(r, "ncont"); x.Morada = S(r, "morada"); x.Local = S(r, "local"); x.CodPost = S(r, "codpost");
                        x.Telefone = S(r, "telefone"); if (x.Telefone == "" || x.Telefone == x.Nome) x.Telefone = S(r, "tlmvl"); if (x.Telefone == x.Nome) x.Telefone = "";
                        x.Tecnico = S(r, "tecnnm"); x.Contacto = S(r, "trab1"); x.Tipo = S(r, "trab5"); x.Estado = S(r, "tabela1"); x.Descricao = S(r, "u_davaria");
                        x.Fechada = r["fechada"] != DBNull.Value && Convert.ToBoolean(r["fechada"]);
                        x.TecResp = S(r, "tabela2");
                        x.Relatorio = S(r, "u_dinterve"); x.ObsInternas = S(r, "obstab2"); x.Encomenda = S(r, "obranome");
                        x.Situacao = S(r, "b2resnego");
                        // Contacto da FO: o próprio (bo2) quando é mesmo dela; senão o «Contacto Climatização» da ficha do cliente; senão o geral.
                        // O telefone/email geral do cliente gravado no bo2 (versões antigas da ponte copiavam-no) não conta como próprio.
                        string telG = S(r, "telefone"), tlmG = S(r, "tlmvl"), b2t = S(r, "b2telefone"), b2e = S(r, "b2email");
                        bool telProprio = b2t != "" && b2t != telG && b2t != tlmG;
                        bool emailProprio = b2e != "" && !b2e.Equals(S(r, "clemail"), StringComparison.OrdinalIgnoreCase);
                        if (x.Contacto == "" && S(r, "c3tacto") != "") x.Contacto = S(r, "c3tacto");
                        if (S(r, "c3tele") != "") x.Telefone = S(r, "c3tele");
                        if (S(r, "b2contacto") != "" && (telProprio || S(r, "c3tacto") == "")) x.Contacto = S(r, "b2contacto");
                        if (telProprio) x.Telefone = b2t;
                        x.EmailContacto = emailProprio ? b2e : (Emails(S(r, "c3email")) != "" ? Emails(S(r, "c3email")) : b2e);
                        // morada da obra (bo2) quando difere da do cliente
                        if (S(r, "b2morada") != "") { x.Morada = S(r, "b2morada"); x.Local = S(r, "b2local"); if (S(r, "b2codpost") != "") x.CodPost = S(r, "b2codpost"); }
                        x.TotalVenda = r["etotaldeb"] == DBNull.Value ? 0 : Convert.ToDecimal(r["etotaldeb"]);
                        x.Criada = r["ousrdata"] == DBNull.Value ? x.Data : Convert.ToDateTime(r["ousrdata"]); x.CriadaPor = S(r, "ousrinis");
                        x.AltData = r["usrdata"] == DBNull.Value ? new DateTime(1900, 1, 1) : Convert.ToDateTime(r["usrdata"]).Date; x.AltHora = S(r, "usrhora");
                        l.Add(x);
                    }
            }
            if (l.Count > 0)
            {
                Dictionary<string, FolhaPHC> porStamp = new Dictionary<string, FolhaPHC>();
                StringBuilder ps = new StringBuilder();
                using (SqlCommand c = new SqlCommand())
                {
                    for (int i = 0; i < l.Count; i++)
                    {
                        porStamp[l[i].Stamp] = l[i];
                        if (i > 0) ps.Append(',');
                        ps.Append("@s" + i);
                        c.Parameters.AddWithValue("@s" + i, l[i].Stamp);
                    }
                    c.Connection = cn;
                    c.CommandText = "SELECT bi.bostamp, bi.ref, bi.design, bi.qtt, bi.unidade, bi.dedata, bi.epu, bi.ettdeb FROM bi WITH (NOLOCK) WHERE bi.bostamp IN (" + ps + ") ORDER BY bi.bostamp, bi.lordem";
                    using (SqlDataReader r = c.ExecuteReader())
                        while (r.Read())
                        {
                            FolhaPHC fo;
                            if (!porStamp.TryGetValue(S(r, "bostamp"), out fo)) continue;
                            LinhaPHC li = new LinhaPHC();
                            li.Ref = S(r, "ref"); li.Design = S(r, "design"); li.Unidade = S(r, "unidade");
                            li.Qtd = r["qtt"] == DBNull.Value ? 0 : Convert.ToDecimal(r["qtt"]);
                            if (r["dedata"] != DBNull.Value && Convert.ToDateTime(r["dedata"]).Year > 1900) li.Data = Convert.ToDateTime(r["dedata"]);
                            li.Preco = r["epu"] == DBNull.Value ? 0 : Convert.ToDecimal(r["epu"]);
                            li.Total = r["ettdeb"] == DBNull.Value ? 0 : Convert.ToDecimal(r["ettdeb"]);
                            if (li.Ref != "" || li.Design != "") fo.Linhas.Add(li);
                        }
                }
                LerTabelasNW(cn, porStamp);
            }
        }
        return l;
    }

    bool ColunaExiste(SqlConnection cn, string tabela, string coluna)
    {
        using (SqlCommand c = new SqlCommand("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t AND COLUMN_NAME = @c", cn))
        {
            c.Parameters.AddWithValue("@t", tabela);
            c.Parameters.AddWithValue("@c", coluna);
            return Convert.ToInt32(c.ExecuteScalar()) > 0;
        }
    }

    HashSet<string> tabelas;
    bool Existe(SqlConnection cn, string tabela)
    {
        if (tabelas == null)
        {
            tabelas = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (SqlCommand c = new SqlCommand("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) tabelas.Add(r.GetString(0));
        }
        return tabelas.Contains(tabela);
    }

    // Tabelas da NetWorker: registo de tempos, valores por hora, historico (NWService) e tarefas.
    void LerTabelasNW(SqlConnection cn, Dictionary<string, FolhaPHC> porStamp)
    {
        string[] stamps = new string[porStamp.Count];
        porStamp.Keys.CopyTo(stamps, 0);
        Ler(cn, "U_NWRegistoTempos", "SELECT BOSTAMP AS s, DATA, NTOTALHORAS, FUNCIONARIO FROM U_NWRegistoTempos WITH (NOLOCK) WHERE BOSTAMP IN ({0}) ORDER BY DATA",
            stamps, delegate(SqlDataReader r)
            {
                FolhaPHC fo;
                if (!porStamp.TryGetValue(S(r, "s"), out fo)) return;
                TempoPHC t = new TempoPHC();
                t.Data = r["DATA"] == DBNull.Value ? fo.Data : Convert.ToDateTime(r["DATA"]);
                t.Horas = r["NTOTALHORAS"] == DBNull.Value ? 0 : Convert.ToDecimal(r["NTOTALHORAS"]);
                t.Funcionario = S(r, "FUNCIONARIO");
                fo.Tempos.Add(t);
            });
        Ler(cn, "U_NWRegistoValores", "SELECT BOSTAMP AS s, DATA, NTOTALHORAS, TIPOINTERVENCAO, TIPOTECNICO, preco, total FROM U_NWRegistoValores WITH (NOLOCK) WHERE BOSTAMP IN ({0}) ORDER BY DATA",
            stamps, delegate(SqlDataReader r)
            {
                FolhaPHC fo;
                if (!porStamp.TryGetValue(S(r, "s"), out fo)) return;
                ValorPHC v = new ValorPHC();
                v.Data = r["DATA"] == DBNull.Value ? fo.Data : Convert.ToDateTime(r["DATA"]);
                v.Horas = r["NTOTALHORAS"] == DBNull.Value ? 0 : Convert.ToDecimal(r["NTOTALHORAS"]);
                v.TipoIntervencao = S(r, "TIPOINTERVENCAO"); v.TipoTecnico = S(r, "TIPOTECNICO");
                v.Preco = r["preco"] == DBNull.Value ? 0 : Convert.ToDecimal(r["preco"]);
                v.Total = r["total"] == DBNull.Value ? 0 : Convert.ToDecimal(r["total"]);
                fo.Valores.Add(v);
            });
        Ler(cn, "NWService", "SELECT BOSTAMP AS s, data, texto FROM NWService WITH (NOLOCK) WHERE BOSTAMP IN ({0}) ORDER BY data, id",
            stamps, delegate(SqlDataReader r)
            {
                FolhaPHC fo;
                if (!porStamp.TryGetValue(S(r, "s"), out fo) || r["data"] == DBNull.Value) return;
                string t = S(r, "texto");
                if (t == "" || t == "Estado:") return;
                DateTime d = Convert.ToDateTime(r["data"]);
                if (fo.Servico.Count > 0 && fo.Servico[fo.Servico.Count - 1].Value == t) return; // repetido (um por destinatario)
                fo.Servico.Add(new KeyValuePair<DateTime, string>(d, t));
            });
        Ler(cn, "NW_Tarefas", "SELECT bostamp AS s, descricao FROM NW_Tarefas WITH (NOLOCK) WHERE bostamp IN ({0}) ORDER BY lordem",
            stamps, delegate(SqlDataReader r)
            {
                FolhaPHC fo;
                if (porStamp.TryGetValue(S(r, "s"), out fo) && S(r, "descricao") != "" && !fo.Tarefas.Contains(S(r, "descricao"))) fo.Tarefas.Add(S(r, "descricao")); // a NetWorker grava cada tarefa repetida
            });
    }

    delegate void Leitor(SqlDataReader r);

    void Ler(SqlConnection cn, string tabela, string sql, string[] stamps, Leitor f)
    {
        if (!Existe(cn, tabela) || stamps.Length == 0) return;
        using (SqlCommand c = new SqlCommand())
        {
            StringBuilder ps = new StringBuilder();
            for (int i = 0; i < stamps.Length; i++)
            {
                if (i > 0) ps.Append(',');
                ps.Append("@t" + i);
                c.Parameters.AddWithValue("@t" + i, stamps[i]);
            }
            c.Connection = cn;
            c.CommandText = string.Format(sql, ps);
            try
            {
                using (SqlDataReader r = c.ExecuteReader())
                    while (r.Read()) f(r);
            }
            catch (Exception e) { Log.Erro("Leitura de " + tabela + ": " + e.Message); }
        }
    }

    public List<DuracaoPHC> Duracoes(DateTime desde)
    {
        List<DuracaoPHC> l = new List<DuracaoPHC>();
        using (SqlConnection cn = Abrir())
        {
            if (!Existe(cn, "U_NWRegistoTempos")) return l;
            using (SqlCommand c = new SqlCommand(
                "SELECT t.BOSTAMP AS s, bo.no, bo.trab5, CONVERT(date, t.DATA) AS dia, t.FUNCIONARIO, SUM(t.NTOTALHORAS) AS horas " +
                "FROM U_NWRegistoTempos t WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = t.BOSTAMP " +
                "WHERE bo.ndos = @n AND t.DATA >= @d AND t.NTOTALHORAS > 0 " +
                "GROUP BY t.BOSTAMP, bo.no, bo.trab5, CONVERT(date, t.DATA), t.FUNCIONARIO", cn))
            {
                c.CommandTimeout = 120;
                c.Parameters.AddWithValue("@n", cfg.GetInt("SerieFolhas", 114));
                c.Parameters.AddWithValue("@d", desde);
                using (SqlDataReader r = c.ExecuteReader())
                    while (r.Read())
                    {
                        DuracaoPHC x = new DuracaoPHC();
                        x.Stamp = S(r, "s"); x.ClienteNo = Convert.ToInt64(r["no"]); x.Trab5 = S(r, "trab5");
                        x.Dia = Convert.ToDateTime(r["dia"]); x.Funcionario = S(r, "FUNCIONARIO"); x.Horas = Convert.ToDecimal(r["horas"]);
                        l.Add(x);
                    }
            }
        }
        return l;
    }

    public long MaiorNumero(int ano)
    {
        using (SqlConnection cn = Abrir())
        // a série 114 não recomeça no ano: o maior de sempre (o ano fica só no nome do contador da plataforma)
        using (SqlCommand c = new SqlCommand("SELECT ISNULL(MAX(obrano), 0) FROM bo WITH (NOLOCK) WHERE ndos = @n", cn))
        {
            c.Parameters.AddWithValue("@n", cfg.GetInt("SerieFolhas", 114));
            c.Parameters.AddWithValue("@a", ano);
            return Convert.ToInt64(c.ExecuteScalar());
        }
    }

    // Diagnostico: para uma serie, que colunas de texto de bo/bo2/bo3 estao preenchidas e um exemplo de cada.
    public List<string> CamposPreenchidos(int ndos)
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            foreach (string t in new string[] { "bo", "bo2", "bo3" })
            {
                List<string> cols = new List<string>();
                using (SqlCommand c = new SqlCommand("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t " +
                    "AND DATA_TYPE IN ('varchar','nvarchar','char','nchar','text','ntext') AND COLUMN_NAME NOT LIKE '%stamp' " +
                    "AND COLUMN_NAME NOT IN ('ousrinis','usrinis','nmdos','origem') ORDER BY COLUMN_NAME", cn))
                {
                    c.Parameters.AddWithValue("@t", t);
                    using (SqlDataReader r = c.ExecuteReader()) while (r.Read()) cols.Add(r.GetString(0));
                }
                l.Add("");
                l.Add("--- " + t + ": colunas de texto preenchidas na serie " + ndos + " (quantas folhas | exemplo da mais recente)");
                string junta = t == "bo" ? "" : " INNER JOIN bo b WITH (NOLOCK) ON b.bostamp = x." + t + "stamp";
                string serie = t == "bo" ? "x.ndos" : "b.ndos";
                string ordem = t == "bo" ? "x.dataobra" : "b.dataobra";
                foreach (string col in cols)
                {
                    string cond = "LTRIM(RTRIM(CAST(x.[" + col + "] AS NVARCHAR(4000)))) <> ''";
                    string sql = "SELECT COUNT(*) FROM " + t + " x WITH (NOLOCK)" + junta + " WHERE " + serie + " = @n AND " + cond + "; " +
                                 "SELECT TOP 1 CAST(x.[" + col + "] AS NVARCHAR(4000)) FROM " + t + " x WITH (NOLOCK)" + junta + " WHERE " + serie + " = @n AND " + cond + " ORDER BY " + ordem + " DESC";
                    try
                    {
                        using (SqlCommand c = new SqlCommand(sql, cn))
                        {
                            c.Parameters.AddWithValue("@n", ndos);
                            using (SqlDataReader r = c.ExecuteReader())
                            {
                                r.Read();
                                int n = r.GetInt32(0);
                                if (n == 0) continue;
                                r.NextResult();
                                string ex = r.Read() ? r.GetString(0).Trim().Replace("\r", " ").Replace("\n", " ") : "";
                                if (ex.Length > 120) ex = ex.Substring(0, 120) + "...";
                                l.Add(string.Format("  {0,-22} {1,6} | {2}", col, n, ex));
                            }
                        }
                    }
                    catch (Exception e) { l.Add("  " + col + ": (" + e.Message + ")"); }
                }
            }
        }
        return l;
    }

    // Diagnostico: mostra um dossier interno completo (campos preenchidos de bo/bo2/bo3 e linhas bi) e um resumo da serie.
    // ---- artigos do armazem da climatizacao (ArmazemAC, por omissao 99)
    int ArmazemAC { get { return cfg.GetInt("ArmazemAC", 99); } }

    // Famílias de artigos da climatização: FamiliasAC=codigo1;codigo2 no .ini, ou (por omissão) as famílias cujo nome
    // tem «ar condicionado». Referências NOVAS destas famílias (criadas desde ArtigosNovosDesde, por omissão 08/12/2026)
    // vão para a plataforma mesmo antes de terem stock no armazém da climatização.
    List<string> familiasAC;
    public List<string> FamiliasAC(SqlConnection cn)
    {
        if (familiasAC != null) return familiasAC;
        List<string> l = new List<string>();
        string conf = cfg.Get("FamiliasAC", "").Trim();
        if (conf != "") { foreach (string x in conf.Split(';', ',')) if (x.Trim() != "") l.Add(x.Trim()); }
        else
            try
            {
                using (SqlCommand c = new SqlCommand("SELECT ref FROM stfami WITH (NOLOCK) WHERE nome LIKE '%ar condicionado%' OR nome LIKE '%ar-condicionado%' OR nome LIKE '%ar condic%'", cn))
                using (SqlDataReader r = c.ExecuteReader())
                    while (r.Read()) { string x = Valor(r[0]); if (x != "") l.Add(x); }
            }
            catch (Exception e) { Log.Erro("Familias de ar condicionado (stfami): " + e.Message); }
        familiasAC = l;
        return l;
    }
    DateTime ArtigosNovosDesde
    {
        get
        {
            DateTime d;
            return DateTime.TryParseExact(cfg.Get("ArtigosNovosDesde", "2026-12-08"), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out d) ? d : new DateTime(2026, 12, 8);
        }
    }
    public List<string> ListaFamilias()
    {
        List<string> o = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            List<string> ac = FamiliasAC(cn);
            o.Add("Familias de ar condicionado usadas: " + (ac.Count > 0 ? string.Join(", ", ac.ToArray()) : "(nenhuma — defina FamiliasAC no .ini)"));
            o.Add("Referencias novas destas familias criadas desde " + ArtigosNovosDesde.ToString("dd-MM-yyyy") + " vao para a plataforma mesmo sem stock no armazem " + ArmazemAC + ".");
            o.Add("");
            o.Add("Todas as familias do PHC (codigo · nome · n.º de referencias):");
            using (SqlCommand c = new SqlCommand("SELECT f.ref, f.nome, (SELECT COUNT(*) FROM st WITH (NOLOCK) WHERE st.familia = f.ref) FROM stfami f WITH (NOLOCK) ORDER BY f.ref", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) o.Add("  " + Valor(r[0]) + " · " + Valor(r[1]) + " · " + Valor(r[2]));
        }
        return o;
    }

    public List<string> ArtigosAlterados(DateTime? desde)
    {
        List<string> l = new List<string>();
        HashSet<string> vistos = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string sqlTxt = desde.HasValue
            ? "SELECT DISTINCT x.ref FROM (" +
              " SELECT st.ref FROM st WITH (NOLOCK) JOIN sa WITH (NOLOCK) ON sa.ref = st.ref AND sa.armazem = @a WHERE st.usrdata >= @d OR sa.usrdata >= @d" +
              " UNION SELECT bi.ref FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp" +
              "   WHERE bo.ndos IN (114, 111, 115) AND bi.armazem = @a AND bi.ref <> '' AND (bo.usrdata >= @d OR bi.usrdata >= @d)" +
              // movimentos de stock do armazém (compras/Registo de Material AC, faturas, acertos...): o stock pode mudar sem mexer em st/sa.usrdata
              " UNION SELECT sl.ref FROM sl WITH (NOLOCK) WHERE sl.ousrdata >= @d AND sl.armazem = @a AND sl.ref <> ''" +
              ") x"
            : "SELECT st.ref FROM st WITH (NOLOCK) JOIN sa WITH (NOLOCK) ON sa.ref = st.ref AND sa.armazem = @a WHERE st.inactivo = 0";
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand(sqlTxt, cn))
        {
            c.CommandTimeout = 120;
            c.Parameters.AddWithValue("@a", ArmazemAC);
            if (desde.HasValue) c.Parameters.AddWithValue("@d", desde.Value.Date);
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) { string x = Valor(r[0]); if (x != "" && vistos.Add(x)) l.Add(x); }
            // referências novas das famílias de ar condicionado, mesmo ainda sem stock no armazém
            List<string> fam = FamiliasAC(cn);
            if (fam.Count > 0)
            {
                List<string> ps = new List<string>();
                using (SqlCommand c2 = new SqlCommand())
                {
                    c2.Connection = cn;
                    c2.CommandTimeout = 120;
                    for (int i = 0; i < fam.Count; i++) { ps.Add("@f" + i); c2.Parameters.AddWithValue("@f" + i, fam[i]); }
                    c2.Parameters.AddWithValue("@novos", ArtigosNovosDesde);
                    c2.CommandText = "SELECT st.ref FROM st WITH (NOLOCK) WHERE st.familia IN (" + string.Join(", ", ps.ToArray()) + ") AND st.inactivo = 0 AND st.ousrdata >= @novos" +
                                     (desde.HasValue ? " AND st.usrdata >= @d" : "");
                    if (desde.HasValue) c2.Parameters.AddWithValue("@d", desde.Value.Date);
                    using (SqlDataReader r = c2.ExecuteReader())
                        while (r.Read()) { string x = Valor(r[0]); if (x != "" && vistos.Add(x)) l.Add(x); }
                }
            }
        }
        return l;
    }

    // Stock no armazem, reservado em FO abertas (114) e ainda em Guias abertas (111) sem passar para FO.
    // Fornecedores do Registo de Material AC (série 115) dos últimos 3 anos, ativos: para a plataforma escolher nas compras.
    public List<string[]> LerFornecedores()
    {
        List<string[]> l = new List<string[]>();
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand(
            "SELECT no, nome, ncont, morada, local, codpost FROM fl WITH (NOLOCK) WHERE estab = 0 AND ISNULL(inactivo, 0) = 0 " +
            "AND (no IN (SELECT DISTINCT no FROM bo WITH (NOLOCK) WHERE ndos = 115 AND dataobra >= DATEADD(year, -3, GETDATE()))" +
            // fornecedores novos (criados desde a passagem a produção): aparecem logo, antes da primeira compra
            " OR ousrdata >= @novos)", cn))
        {
            c.CommandTimeout = 120;
            c.Parameters.AddWithValue("@novos", ArtigosNovosDesde);
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read())
                    l.Add(new[] { Convert.ToString(r["no"]).Trim(), Convert.ToString(r["nome"]).Trim(), Convert.ToString(r["ncont"]).Trim(),
                                  Convert.ToString(r["morada"]).Trim(), Convert.ToString(r["local"]).Trim(), Convert.ToString(r["codpost"]).Trim() });
        }
        return l;
    }

    public List<EquipPHC> EquipamentosEmArmazem()
    {
        List<EquipPHC> l = new List<EquipPHC>();
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand(
            "SELECT serie, ref, design, marca, maquina, noarm FROM ma WITH (NOLOCK) WHERE casa = 1 AND noarm = @a AND LTRIM(RTRIM(serie)) <> ''", cn))
        {
            c.CommandTimeout = 120;
            c.Parameters.AddWithValue("@a", ArmazemAC);
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read())
                {
                    EquipPHC e = new EquipPHC();
                    e.Serie = S(r, "serie"); e.Ref = S(r, "ref"); e.Design = S(r, "design"); e.Marca = S(r, "marca"); e.Modelo = S(r, "maquina");
                    e.Armazem = Convert.ToInt32(r["noarm"]);
                    l.Add(e);
                }
        }
        return l;
    }

    public List<ArtigoPHC> LerArtigos(List<string> refs)
    {
        List<ArtigoPHC> l = new List<ArtigoPHC>();
        if (refs.Count == 0) return l;
        using (SqlConnection cn = Abrir())
            for (int i = 0; i < refs.Count; i += 100)
            {
                List<string> parte = refs.GetRange(i, Math.Min(100, refs.Count - i));
                StringBuilder ps = new StringBuilder();
                using (SqlCommand c = new SqlCommand())
                {
                    c.Connection = cn;
                    c.CommandTimeout = 120;
                    for (int k = 0; k < parte.Count; k++) { if (k > 0) ps.Append(','); ps.Append("@r" + k); c.Parameters.AddWithValue("@r" + k, parte[k]); }
                    c.Parameters.AddWithValue("@a", ArmazemAC);
                    c.Parameters.AddWithValue("@dg", DateTime.Today.AddDays(-cfg.GetInt("GuiasDiasAbertas", 30)));
                    c.CommandText = "SELECT st.ref, st.design, st.unidade, st.faminome, st.inactivo, st.epcusto, st.epv1, ISNULL(st.stns, 0) AS stns, " + (StTemNoserie(cn) ? "st.noserie" : "0") + " AS noserie, ISNULL(sa.stock, 0) AS stock, " +
                        "ISNULL((SELECT SUM(bi.qtt) FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp " +
                        "  WHERE bi.ref = st.ref AND bo.ndos = 114 AND bo.fechada = 0 AND (bi.armazem = @a OR ISNULL((SELECT SUM(s2.stock) FROM sa s2 WITH (NOLOCK) WHERE s2.ref = bi.ref AND s2.armazem = bi.armazem), 0) <= 0) AND bi.ousrinis <> 'PONTE'), 0) AS reservado, " +
                        // FO e guias: linhas do armazem AC (99) e tambem as de outro armazem que nao tem stock desta referencia
                        // (ex.: FO antigas com a linha no armazem 4: o material saiu do 99)
                        // em guias abertas: o que levou (qtt) menos o que ja passou para FO (qtt2), so das guias dos ultimos GuiasDiasAbertas dias
                        "ISNULL((SELECT SUM(CASE WHEN bi.qtt > ISNULL(bi.qtt2, 0) THEN bi.qtt - ISNULL(bi.qtt2, 0) ELSE 0 END) FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp " +
                        "  WHERE bi.ref = st.ref AND bo.ndos = 111 AND bo.fechada = 0 AND (bi.armazem = @a OR ISNULL((SELECT SUM(s2.stock) FROM sa s2 WITH (NOLOCK) WHERE s2.ref = bi.ref AND s2.armazem = bi.armazem), 0) <= 0) AND bo.dataobra >= @dg AND bi.ousrinis <> 'PONTE'), 0) AS emguias " +
                        "FROM st WITH (NOLOCK) LEFT JOIN sa WITH (NOLOCK) ON sa.ref = st.ref AND sa.armazem = @a WHERE st.ref IN (" + ps + ")";
                    using (SqlDataReader r = c.ExecuteReader())
                        while (r.Read())
                        {
                            ArtigoPHC a = new ArtigoPHC();
                            a.Ref = Valor(r["ref"]); a.Design = Valor(r["design"]); a.Unidade = Valor(r["unidade"]); a.Familia = Valor(r["faminome"]);
                            a.Inativo = Valor(r["inactivo"]) == "1" || Valor(r["inactivo"]).ToLower() == "true";
                            a.Stock = Dec(r["stock"]); a.Reservado = Dec(r["reservado"]); a.EmGuias = Dec(r["emguias"]); a.Custo = Dec(r["epcusto"]); a.Pvp = Dec(r["epv1"]);
                            a.ComSerie = Valor(r["noserie"]) == "1" || Valor(r["noserie"]).ToLower() == "true";
                            a.Servico = Valor(r["stns"]) == "1" || Valor(r["stns"]).ToLower() == "true";
                            l.Add(a);
                        }
                }
            }
        return l;
    }
    // st.noserie = artigo gerido por numero de serie (equipamentos)
    int stNoserie = -1;
    bool StTemNoserie(SqlConnection cn)
    {
        if (stNoserie < 0)
            using (SqlCommand c = new SqlCommand("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'st' AND COLUMN_NAME = 'noserie'", cn))
                stNoserie = Convert.ToInt32(c.ExecuteScalar()) > 0 ? 1 : 0;
        return stNoserie == 1;
    }
    static decimal Dec(object o) { return o == null || o == DBNull.Value ? 0m : Math.Round(Convert.ToDecimal(o), 3); }

    // Diagnostico de stock (so leitura): ficha do artigo, stock por armazem e quantidades em dossiers abertos.
    // /cliente NO [ESTAB]: todos os campos preenchidos da ficha do cliente (só leitura)
    public List<string> VerCliente(long no, int estab)
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand("SELECT TOP 1 * FROM cl WITH (NOLOCK) WHERE no = @n AND estab = @e", cn))
        {
            c.Parameters.AddWithValue("@n", no); c.Parameters.AddWithValue("@e", estab);
            using (SqlDataReader r = c.ExecuteReader())
            {
                if (!r.Read()) { l.Add("(cliente " + no + "/" + estab + " nao encontrado)"); return l; }
                for (int i = 0; i < r.FieldCount; i++) { string v = Valor(r[i]); if (v != "") l.Add("  " + r.GetName(i) + " = " + v); }
            }
        }
        return l;
    }

    public List<string> VerArtigo(string referencia)
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            string[] consultas = {
                "st|SELECT TOP 1 * FROM st WITH (NOLOCK) WHERE ref = @r",
                "sa (stock por armazem)|SELECT * FROM sa WITH (NOLOCK) WHERE ref = @r",
            };
            foreach (string q in consultas)
            {
                string[] p = q.Split('|');
                l.Add("");
                l.Add("--- " + p[0] + " (so campos preenchidos)");
                using (SqlCommand c = new SqlCommand(p[1], cn))
                {
                    c.Parameters.AddWithValue("@r", referencia);
                    try
                    {
                        using (SqlDataReader r = c.ExecuteReader())
                        {
                            int n = 0;
                            while (r.Read() && n < 20)
                            {
                                n++;
                                if (n > 1) l.Add("  --");
                                for (int i = 0; i < r.FieldCount; i++) { string v = Valor(r[i]); if (v != "") l.Add("  " + r.GetName(i) + " = " + v); }
                            }
                            if (n == 0) l.Add("  (nada)");
                        }
                    }
                    catch (Exception e) { l.Add("  (" + e.Message + ")"); }
                }
            }
            l.Add("");
            l.Add("--- quantidades desta referencia em dossiers (abertos / fechados), por serie e armazem");
            using (SqlCommand c = new SqlCommand("SELECT bo.ndos, bo.nmdos, bi.armazem, bi.ar2mazem, bo.fechada, COUNT(*) AS linhas, SUM(bi.qtt) AS qtd " +
                "FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp WHERE bi.ref = @r " +
                "GROUP BY bo.ndos, bo.nmdos, bi.armazem, bi.ar2mazem, bo.fechada ORDER BY bo.ndos, bo.fechada", cn))
            {
                c.Parameters.AddWithValue("@r", referencia);
                try
                {
                    using (SqlDataReader r = c.ExecuteReader())
                        while (r.Read())
                            l.Add("  serie " + r["ndos"] + " " + Valor(r["nmdos"]) + " | armazem " + Valor(r["armazem"]) + " -> " + Valor(r["ar2mazem"]) +
                                  " | " + (Valor(r["fechada"]) == "1" || Valor(r["fechada"]).ToLower() == "true" ? "fechados" : "ABERTOS") + ": " + r["linhas"] + " linhas, qtd " + Valor(r["qtd"]));
                }
                catch (Exception e) { l.Add("  (" + e.Message + ")"); }
            }
            l.Add("");
            l.Add("--- ultima linha desta referencia numa Guia (serie 111), campos preenchidos");
            using (SqlCommand c = new SqlCommand("SELECT TOP 1 bi.* FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp " +
                "WHERE bi.ref = @r AND bo.ndos = 111 ORDER BY bo.dataobra DESC", cn))
            {
                c.Parameters.AddWithValue("@r", referencia);
                try
                {
                    using (SqlDataReader r = c.ExecuteReader())
                        if (r.Read()) { for (int i = 0; i < r.FieldCount; i++) { string v = Valor(r[i]); if (v != "") l.Add("  " + r.GetName(i) + " = " + v); } }
                        else l.Add("  (nenhuma)");
                }
                catch (Exception e) { l.Add("  (" + e.Message + ")"); }
            }
        }
        return l;
    }

    // Procura artigos pela designacao ou referencia, com o stock de cada armazem (so leitura).
    public List<string> ProcurarArtigos(string texto)
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand("SELECT TOP 30 st.ref, st.design, st.unidade, " +
            "(SELECT ' ' + CAST(sa.armazem AS varchar(10)) + ':' + CAST(CAST(sa.stock AS decimal(18,3)) AS varchar(30)) FROM sa WITH (NOLOCK) WHERE sa.ref = st.ref AND sa.stock <> 0 FOR XML PATH('')) AS stocks " +
            "FROM st WITH (NOLOCK) WHERE st.ref LIKE @t OR st.design LIKE @t ORDER BY st.ref", cn))
        {
            c.Parameters.AddWithValue("@t", "%" + texto + "%");
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) l.Add(Valor(r["ref"]) + " | " + Valor(r["design"]) + " | " + Valor(r["unidade"]) + " | stock por armazem:" + (Valor(r["stocks"]) == "" ? " (nenhum)" : Valor(r["stocks"])));
        }
        if (l.Count == 0) l.Add("(nenhum artigo com \"" + texto + "\")");
        return l;
    }

    // Como se usam as Guias 111: abertas/fechadas, ligadas a Folha de Obra, armazens das linhas (so leitura).
    public List<string> ResumoGuias()
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            string[] q = {
                "Guias por ano e estado|SELECT bo.boano AS a, bo.fechada AS f, COUNT(*) AS n FROM bo WITH (NOLOCK) WHERE bo.ndos = 111 GROUP BY bo.boano, bo.fechada ORDER BY bo.boano, bo.fechada",
                "Linhas das guias (ultimos 12 meses) por documento de origem|SELECT ISNULL(bi.nmdoc,'') AS a, CASE WHEN bi.fno > 0 THEN 'com n.' ELSE 'sem n.' END AS f, COUNT(*) AS n FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp WHERE bo.ndos = 111 AND bo.dataobra >= DATEADD(month,-12,GETDATE()) GROUP BY bi.nmdoc, CASE WHEN bi.fno > 0 THEN 'com n.' ELSE 'sem n.' END",
                "Linhas das guias (ultimos 12 meses) por armazem -> armazem destino|SELECT CAST(bi.armazem AS varchar(10)) AS a, CAST(bi.ar2mazem AS varchar(10)) AS f, COUNT(*) AS n FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp WHERE bo.ndos = 111 AND bo.dataobra >= DATEADD(month,-12,GETDATE()) GROUP BY bi.armazem, bi.ar2mazem",
                "Guias por viatura (ultimos 12 meses)|SELECT ISNULL(bo.maquina,'') AS a, '' AS f, COUNT(*) AS n FROM bo WITH (NOLOCK) WHERE bo.ndos = 111 AND bo.dataobra >= DATEADD(month,-12,GETDATE()) GROUP BY bo.maquina",
                "Folhas de Obra 114 por armazem das linhas (ultimos 12 meses), abertas/fechadas|SELECT CAST(bi.armazem AS varchar(10)) AS a, CAST(bo.fechada AS varchar(5)) AS f, COUNT(*) AS n FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp WHERE bo.ndos = 114 AND bi.ref <> '' AND bo.dataobra >= DATEADD(month,-12,GETDATE()) GROUP BY bi.armazem, bo.fechada",
            };
            foreach (string x in q)
            {
                string[] p = x.Split('|');
                l.Add(""); l.Add("--- " + p[0]);
                try
                {
                    using (SqlCommand c = new SqlCommand(p[1], cn))
                    using (SqlDataReader r = c.ExecuteReader())
                        while (r.Read()) l.Add("  " + Valor(r["a"]) + " | " + Valor(r["f"]) + " | " + r["n"]);
                }
                catch (Exception e) { l.Add("  (" + e.Message + ")"); }
            }
        }
        return l;
    }

    // Linhas de Guias 111 ainda abertas: quanto levou, quanto ja passou para Folha de Obra (so leitura).
    public List<string> GuiasAbertas()
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand("SELECT TOP 40 bo.obrano, bo.boano, bo.dataobra, bo.maquina, bo.nome, bi.ref, bi.design, bi.qtt, bi.qtt2, bi.fno, bi.nmdoc, bi.unidade " +
            "FROM bi WITH (NOLOCK) JOIN bo WITH (NOLOCK) ON bo.bostamp = bi.bostamp " +
            "WHERE bo.ndos = 111 AND bo.fechada = 0 AND bi.ref <> '' ORDER BY bo.dataobra DESC, bo.obrano DESC, bi.lordem", cn))
        using (SqlDataReader r = c.ExecuteReader())
            while (r.Read())
                l.Add("GTAC " + Valor(r["obrano"]) + "/" + Valor(r["boano"]) + " " + Convert.ToDateTime(r["dataobra"]).ToString("yyyy-MM-dd") + " " + Valor(r["maquina"]) + " " + Valor(r["nome"]) +
                      " | " + Valor(r["ref"]) + " " + Valor(r["design"]) + " | qtt " + Valor(r["qtt"]) + " qtt2 " + Valor(r["qtt2"]) + " " + Valor(r["unidade"]) +
                      " | " + (Valor(r["fno"]) == "" || Valor(r["fno"]) == "0" ? "sem FO" : Valor(r["nmdoc"]) + " " + Valor(r["fno"])));
        if (l.Count == 0) l.Add("(nenhuma guia aberta com linhas)");
        return l;
    }

    // Fase 5 (so leitura): estrutura das tabelas dos dossiers (colunas, tipos, valores por omissao), gatilhos e
    // campos preenchidos nos ultimos documentos da serie - para saber o que o PHC/NetWorker escreve ao criar um documento.
    public List<string> Estrutura(int ndos)
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            foreach (string t in new string[] { "bo", "bo2", "bo3", "bi", "bi2" })
            {
                l.Add(""); l.Add("--- tabela " + t + ": colunas (tipo, nulo, por omissao)");
                using (SqlCommand c = new SqlCommand("SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE, COLUMN_DEFAULT FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t ORDER BY ORDINAL_POSITION", cn))
                {
                    c.Parameters.AddWithValue("@t", t);
                    using (SqlDataReader r = c.ExecuteReader())
                        while (r.Read()) l.Add("  " + r[0] + " " + r[1] + (r[2] == DBNull.Value ? "" : "(" + r[2] + ")") + (Valor(r[3]) == "NO" ? " NOT NULL" : "") + (r[4] == DBNull.Value ? "" : " = " + r[4]));
                }
            }
            l.Add(""); l.Add("--- gatilhos (triggers) nas tabelas dos dossiers e do stock");
            using (SqlCommand c = new SqlCommand("SELECT OBJECT_NAME(parent_id) AS tabela, name, is_disabled FROM sys.triggers WHERE OBJECT_NAME(parent_id) IN ('bo','bo2','bo3','bi','bi2','sa','st','sl') ORDER BY 1, 2", cn))
            using (SqlDataReader r = c.ExecuteReader())
            {
                int n = 0;
                while (r.Read()) { n++; l.Add("  " + r[0] + " | " + r[1] + (Valor(r[2]) == "1" || Valor(r[2]).ToLower() == "true" ? " (desativado)" : "")); }
                if (n == 0) l.Add("  (nenhum)");
            }
            l.Add(""); l.Add("--- ultimos 5 documentos da serie " + ndos + " (quem criou e como)");
            using (SqlCommand c = new SqlCommand("SELECT TOP 5 obrano, boano, dataobra, ousrinis, ousrdata, ousrhora, bostamp, fechada FROM bo WITH (NOLOCK) WHERE ndos = @n ORDER BY ousrdata DESC, ousrhora DESC", cn))
            {
                c.Parameters.AddWithValue("@n", ndos);
                using (SqlDataReader r = c.ExecuteReader())
                    while (r.Read()) l.Add("  " + r[0] + "/" + r[1] + " " + Convert.ToDateTime(r[2]).ToString("yyyy-MM-dd") + " por " + Valor(r[3]) + " em " + Valor(r[4]) + " " + Valor(r[5]) + " | " + Valor(r[6]) + (Valor(r[7]) == "1" || Valor(r[7]).ToLower() == "true" ? " | fechado" : ""));
            }
            l.Add(""); l.Add("--- tabela de numeracao da serie (ts)");
            using (SqlCommand c = new SqlCommand("SELECT * FROM ts WITH (NOLOCK) WHERE ndos = @n", cn))
            {
                c.Parameters.AddWithValue("@n", ndos);
                try
                {
                    using (SqlDataReader r = c.ExecuteReader())
                        if (r.Read()) for (int i = 0; i < r.FieldCount; i++) { string v = Valor(r[i]); if (v != "" && v != "0") l.Add("  " + r.GetName(i) + " = " + v); }
                }
                catch (Exception e) { l.Add("  (" + e.Message + ")"); }
            }
        }
        return l;
    }

    // Armazens existentes e quantos artigos/stock tem cada um (so leitura).
    public List<string> ListaArmazens()
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        using (SqlCommand c = new SqlCommand("SELECT armazem, COUNT(*) AS artigos, SUM(CASE WHEN stock <> 0 THEN 1 ELSE 0 END) AS comstock, SUM(stock) AS total " +
            "FROM sa WITH (NOLOCK) GROUP BY armazem ORDER BY armazem", cn))
        using (SqlDataReader r = c.ExecuteReader())
            while (r.Read()) l.Add("armazem " + Valor(r["armazem"]) + ": " + r["artigos"] + " artigos, " + r["comstock"] + " com stock, total " + Valor(r["total"]));
        if (l.Count == 0) l.Add("(tabela sa vazia)");
        return l;
    }

    public List<string> VerDossier(int ndos, long numero)
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            using (SqlCommand c = new SqlCommand("SELECT COUNT(*) AS n, SUM(CASE WHEN fechada = 1 THEN 1 ELSE 0 END) AS fechadas, " +
                "MIN(dataobra) AS d1, MAX(dataobra) AS d2 FROM bo WITH (NOLOCK) WHERE ndos = @n", cn))
            {
                c.Parameters.AddWithValue("@n", ndos);
                using (SqlDataReader r = c.ExecuteReader())
                    if (r.Read())
                        l.Add("Serie " + ndos + ": " + r["n"] + " documentos, " + r["fechadas"] + " fechados, de " +
                              (r["d1"] == DBNull.Value ? "-" : Convert.ToDateTime(r["d1"]).ToString("yyyy-MM-dd")) + " a " +
                              (r["d2"] == DBNull.Value ? "-" : Convert.ToDateTime(r["d2"]).ToString("yyyy-MM-dd")));
            }
            string stamp = null;
            using (SqlCommand c = new SqlCommand(numero > 0
                ? "SELECT TOP 1 bostamp FROM bo WITH (NOLOCK) WHERE ndos = @n AND obrano = @o ORDER BY boano DESC"
                : "SELECT TOP 1 bostamp FROM bo WITH (NOLOCK) WHERE ndos = @n ORDER BY dataobra DESC, obrano DESC", cn))
            {
                c.Parameters.AddWithValue("@n", ndos);
                c.Parameters.AddWithValue("@o", numero);
                object o = c.ExecuteScalar();
                if (o != null) stamp = o.ToString().Trim();
            }
            if (stamp == null) { l.Add("Documento nao encontrado."); return l; }
            foreach (string t in new string[] { "bo", "bo2", "bo3" })
            {
                l.Add("");
                l.Add("--- " + t + " (so campos preenchidos)");
                using (SqlCommand c = new SqlCommand("SELECT * FROM " + t + " WITH (NOLOCK) WHERE " + t + "stamp = @s", cn))
                {
                    c.Parameters.AddWithValue("@s", stamp);
                    try
                    {
                        using (SqlDataReader r = c.ExecuteReader())
                            if (r.Read())
                                for (int i = 0; i < r.FieldCount; i++)
                                {
                                    string v = Valor(r[i]);
                                    if (v != "") l.Add("  " + r.GetName(i) + " = " + v);
                                }
                    }
                    catch (Exception e) { l.Add("  (" + e.Message + ")"); }
                }
            }
            // Tabelas proprias (ex.: registo de tempos, valor hora) ligadas ao dossier por uma coluna *bostamp.
            List<string[]> ligadas = new List<string[]>();
            using (SqlCommand c = new SqlCommand("SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS " +
                "WHERE COLUMN_NAME LIKE '%bostamp%' AND TABLE_NAME NOT IN ('bo','bo2','bo3','bi','bi2','bo_mail') " +
                "AND TABLE_NAME NOT LIKE '%[_]hist%' ORDER BY TABLE_NAME", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read()) ligadas.Add(new string[] { r.GetString(0), r.GetString(1) });
            foreach (string[] t in ligadas)
            {
                List<string> linhas = new List<string>();
                using (SqlCommand c = new SqlCommand("SELECT TOP 30 * FROM [" + t[0] + "] WITH (NOLOCK) WHERE [" + t[1] + "] = @s", cn))
                {
                    c.Parameters.AddWithValue("@s", stamp);
                    try
                    {
                        using (SqlDataReader r = c.ExecuteReader())
                            while (r.Read())
                            {
                                StringBuilder sb = new StringBuilder("  ");
                                for (int i = 0; i < r.FieldCount; i++)
                                {
                                    string n = r.GetName(i);
                                    if (n.EndsWith("stamp") || n.StartsWith("ousr") || n.StartsWith("usr") || n == "marcada") continue;
                                    string v = Valor(r[i]);
                                    if (v != "") sb.Append(n + "=" + v + "; ");
                                }
                                linhas.Add(sb.ToString());
                            }
                    }
                    catch (Exception e) { linhas.Add("  (" + e.Message + ")"); }
                }
                if (linhas.Count == 0) continue;
                l.Add("");
                l.Add("--- tabela " + t[0] + " (ligada por " + t[1] + ")");
                l.AddRange(linhas);
            }
            l.Add("");
            l.Add("--- linhas (bi, so campos preenchidos)");
            using (SqlCommand c = new SqlCommand("SELECT * FROM bi WITH (NOLOCK) WHERE bostamp = @s ORDER BY lordem", cn))
            {
                c.Parameters.AddWithValue("@s", stamp);
                using (SqlDataReader r = c.ExecuteReader())
                {
                    int k = 0;
                    while (r.Read() && k < 30)
                    {
                        k++;
                        StringBuilder sb = new StringBuilder("  #" + k + ":");
                        for (int i = 0; i < r.FieldCount; i++)
                        {
                            string n = r.GetName(i);
                            if (n.EndsWith("stamp")) continue;
                            string v = Valor(r[i]);
                            if (v != "") sb.Append(" " + n + "=" + v + ";");
                        }
                        l.Add(sb.ToString());
                    }
                }
            }
        }
        return l;
    }

    static string Valor(object o)
    {
        if (o == null || o == DBNull.Value) return "";
        if (o is DateTime) { DateTime d = (DateTime)o; return d.Year <= 1900 ? "" : d.ToString(d.TimeOfDay.Ticks == 0 ? "yyyy-MM-dd" : "yyyy-MM-dd HH:mm"); }
        if (o is bool) return (bool)o ? "1" : "";
        if (o is byte[]) return "";
        string s = Convert.ToString(o, CultureInfo.InvariantCulture).Trim();
        if (s == "0" || s == "0.00" || s == "0.000000" || s == "0.0") return "";
        decimal dec;
        if (decimal.TryParse(s, NumberStyles.Any, CultureInfo.InvariantCulture, out dec) && dec == 0) return "";
        return s.Length > 300 ? s.Substring(0, 300) + "..." : s.Replace("\r", " ").Replace("\n", " ");
    }

    static string Linha(SqlDataReader r)
    {
        string u = r["u"] == DBNull.Value ? "-" : Convert.ToDateTime(r["u"]).ToString("yyyy-MM-dd");
        return string.Format("  {0,4}  {1,-40} {2,9} docs  ultimo {3}", r[0], r[1].ToString().Trim(), r["n"], u);
    }

    ClientePHC Ler(SqlDataReader r)
    {
        ClientePHC x = new ClientePHC();
        x.No = Convert.ToInt64(r["no"]);
        x.Estab = Convert.ToInt32(r["estab"]);
        x.Nome = S(r, "nome"); x.Ncont = S(r, "ncont");
        x.Morada = S(r, "morada"); x.Local = S(r, "local"); x.CodPost = S(r, "codpost");
        x.Telefone = S(r, "telefone"); if (x.Telefone == "") x.Telefone = S(r, "tlmvl");
        x.Email = Emails(S(r, "email")); x.Contacto = S(r, "contacto");
        // «Contacto Climatização» da ficha (3.º contacto: c3tacto / c3tele / c3email) tem prioridade quando preenchido
        if (S(r, "c3tacto") != "")
        {
            x.Contacto = S(r, "c3tacto");
            if (S(r, "c3tele") != "") x.Telefone = S(r, "c3tele");
            string e3 = Emails(S(r, "c3email"));
            if (e3 != "") x.Email = e3;   // todos os emails do contacto (até 5), separados por «; »
        }
        x.Inativo = r["inactivo"] != DBNull.Value && Convert.ToBoolean(r["inactivo"]);
        x.Data = r["usrdata"] == DBNull.Value ? new DateTime(1900, 1, 1) : Convert.ToDateTime(r["usrdata"]).Date;
        x.Hora = S(r, "usrhora");
        return x;
    }

    // «a@x.pt; b@y.pt» (até 5 endereços válidos, pela ordem da ficha)
    public static string Emails(string t)
    {
        List<string> l = new List<string>();
        foreach (string e in (t ?? "").Split(new[] { ';', ',', ' ' }, StringSplitOptions.RemoveEmptyEntries))
            if (Regex.IsMatch(e.Trim(), @"^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$") && !l.Contains(e.Trim()) && l.Count < 5) l.Add(e.Trim());
        return string.Join("; ", l.ToArray());
    }

    public List<ClientePHC> Seguintes(Marca m, int max)
    {
        List<ClientePHC> l = new List<ClientePHC>();
        using (SqlConnection cn = Abrir())
        {
            Colunas(cn);
            string sql =
                "SELECT TOP (@max) " + Campos() + " FROM cl WITH (NOLOCK) " +
                // também os estabelecimentos (estab > 0: outra morada); cursor = n.º × 1000 + estab
                "WHERE (cl.usrdata > @d OR (cl.usrdata = @d AND cl.usrhora > @h) " +
                "OR (cl.usrdata = @d AND cl.usrhora = @h AND (cl.no * 1000 + cl.estab) > @no))" + Filtro() +
                "ORDER BY cl.usrdata, cl.usrhora, cl.no, cl.estab";
            using (SqlCommand c = new SqlCommand(sql, cn))
            {
                c.Parameters.AddWithValue("@max", max);
                c.Parameters.AddWithValue("@d", m.Data);
                c.Parameters.AddWithValue("@h", m.Hora);
                c.Parameters.AddWithValue("@no", m.No);
                using (SqlDataReader r = c.ExecuteReader())
                    while (r.Read()) l.Add(Ler(r));
            }
        }
        return l;
    }

    static string S(SqlDataReader r, string col)
    {
        object o = r[col];
        return o == DBNull.Value ? "" : o.ToString().Trim();
    }

    // Diagnostico: valores mais frequentes de uma coluna da tabela cl (para escolher o filtro).
    public List<string> Valores(string coluna)
    {
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            if (!Colunas(cn).Contains(coluna)) throw new Exception("A tabela cl nao tem a coluna " + coluna + ".");
            using (SqlCommand c = new SqlCommand("SELECT TOP 40 cl.[" + coluna + "] AS v, COUNT(*) AS n FROM cl WITH (NOLOCK) " +
                "WHERE cl.estab = 0" + Filtro() + "GROUP BY cl.[" + coluna + "] ORDER BY COUNT(*) DESC", cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read())
                    l.Add(string.Format("{0,8}  {1}", r["n"], r["v"] == DBNull.Value ? "(vazio)" : "\"" + r["v"].ToString().Trim() + "\""));
        }
        return l;
    }

    // Diagnostico: valores mais frequentes de uma coluna de um dossier interno (bo/bo2/bi), opcionalmente so de uma serie.
    public List<string> ValoresDossier(string tabela, string coluna, int ndos)
    {
        if (Array.IndexOf(new string[] { "bo", "bo2", "bo3", "bi" }, tabela) < 0) throw new Exception("Tabela nao permitida: " + tabela);
        List<string> l = new List<string>();
        using (SqlConnection cn = Abrir())
        {
            bool existe;
            using (SqlCommand c = new SqlCommand("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t AND COLUMN_NAME = @c", cn))
            {
                c.Parameters.AddWithValue("@t", tabela);
                c.Parameters.AddWithValue("@c", coluna);
                existe = Convert.ToInt32(c.ExecuteScalar()) > 0;
            }
            if (!existe) throw new Exception("A tabela " + tabela + " nao tem a coluna " + coluna + ".");
            string junta = tabela == "bo" || tabela == "bi" ? "" : " INNER JOIN bo WITH (NOLOCK) ON bo.bostamp = x." + tabela + "stamp";
            string sql = "SELECT TOP 40 x.[" + coluna + "] AS v, COUNT(*) AS n FROM " + tabela + " x WITH (NOLOCK)" + junta +
                         (ndos > 0 ? " WHERE " + (junta == "" ? "x" : "bo") + ".ndos = " + ndos : "") +
                         " GROUP BY x.[" + coluna + "] ORDER BY COUNT(*) DESC";
            using (SqlCommand c = new SqlCommand(sql, cn))
            using (SqlDataReader r = c.ExecuteReader())
                while (r.Read())
                    l.Add(string.Format("{0,8}  {1}", r["n"], r["v"] == DBNull.Value ? "(vazio)" : "\"" + r["v"].ToString().Trim() + "\""));
        }
        return l;
    }

    public List<string> ListaColunas()
    {
        using (SqlConnection cn = Abrir())
        {
            List<string> l = new List<string>(Colunas(cn));
            l.Sort();
            return l;
        }
    }
}

// So para testes: le os clientes de um ficheiro CSV (separador ;) com as mesmas colunas do PHC.
class FonteCsv : IFonteClientes
{
    List<ClientePHC> todos = new List<ClientePHC>();

    bool ignorarInativos;
    public DateTime Inicio = DateTime.Today;

    public FonteCsv(string f, bool ignorar)
    {
        ignorarInativos = ignorar;
        string[] ls = File.ReadAllLines(f, Encoding.UTF8);
        string[] cab = ls[0].Split(';');
        for (int i = 1; i < ls.Length; i++)
        {
            if (ls[i].Trim() == "") continue;
            string[] v = ls[i].Split(';');
            Dictionary<string, string> d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int k = 0; k < cab.Length; k++) d[cab[k]] = k < v.Length ? v[k] : "";
            ClientePHC x = new ClientePHC();
            x.No = long.Parse(d["no"]); x.Estab = int.Parse(d["estab"]);
            x.Nome = d["nome"]; x.Ncont = d["ncont"]; x.Morada = d["morada"]; x.Local = d["local"]; x.CodPost = d["codpost"];
            x.Telefone = d["telefone"]; x.Email = d["email"]; x.Contacto = d["contacto"]; x.Inativo = d["inactivo"] == "1";
            x.Data = DateTime.ParseExact(d["usrdata"], "yyyy-MM-dd", CultureInfo.InvariantCulture); x.Hora = d["usrhora"];
            todos.Add(x);
        }
    }

    public int Total() { return todos.FindAll(delegate(ClientePHC c) { return c.Estab == 0; }).Count; }

    // Nos testes, "documentos recentes" vem de uma lista de numeros em FonteTesteDocumentos.
    public List<long> ComDocs = new List<long>();
    public List<ClientePHC> ComDocumentosRecentes(DateTime desde, HashSet<long> jaEnviados, int max)
    {
        List<ClientePHC> l = todos.FindAll(delegate(ClientePHC c) { return c.Estab == 0 && !c.Inativo && ComDocs.Contains(c.No) && !jaEnviados.Contains(c.No); });
        return l.GetRange(0, Math.Min(max, l.Count));
    }

    public List<ClientePHC> Seguintes(Marca m, int max)
    {
        List<ClientePHC> l = todos.FindAll(delegate(ClientePHC c)
        {
            if (c.Estab != 0) return false;
            if (ignorarInativos && c.Inativo && c.Data < Inicio) return false;
            int a = c.Data.CompareTo(m.Data);
            if (a != 0) return a > 0;
            int b = string.CompareOrdinal(c.Hora, m.Hora);
            if (b != 0) return b > 0;
            return c.No > m.No;
        });
        l.Sort(delegate(ClientePHC x, ClientePHC y)
        {
            int a = x.Data.CompareTo(y.Data); if (a != 0) return a;
            int b = string.CompareOrdinal(x.Hora, y.Hora); if (b != 0) return b;
            return x.No.CompareTo(y.No);
        });
        return l.GetRange(0, Math.Min(max, l.Count));
    }
}

// ---------------------------------------------------------------- folhas de obra do PHC (dossier 114)
class LinhaPHC { public string Ref = "", Design = "", Unidade = ""; public decimal Qtd, Preco, Total; public DateTime? Data; }
class TempoPHC { public DateTime Data; public decimal Horas; public string Funcionario = ""; }
class ValorPHC { public DateTime Data; public decimal Horas, Preco, Total; public string TipoIntervencao = "", TipoTecnico = ""; }

class FolhaPHC
{
    public string Stamp = "";
    public long Numero;
    public int Ano;
    public DateTime Data;
    public DateTime Marcacao = new DateTime(1900, 1, 1); // bo.dataopen = «Marcação Cliente» (data agendada)
    public string Hora = "";
    public long ClienteNo;
    public int ClienteEstab;   // estabelecimento do cliente (0 = principal)
    public string IdCliente { get { return "phc-" + ClienteNo + (ClienteEstab != 0 ? "-" + ClienteEstab : ""); } }
    public string Nome = "", Ncont = "", Morada = "", Local = "", CodPost = "", Telefone = "";
    public string Tecnico = "", Contacto = "", Tipo = "", Estado = "", Descricao = "";
    public bool Fechada;
    public DateTime Criada;
    public string CriadaPor = "";
    public DateTime AltData;
    public string AltHora = "";
    public List<LinhaPHC> Linhas = new List<LinhaPHC>();
    public List<TempoPHC> Tempos = new List<TempoPHC>();
    public List<ValorPHC> Valores = new List<ValorPHC>();
    public List<KeyValuePair<DateTime, string>> Servico = new List<KeyValuePair<DateTime, string>>();
    public List<string> Tarefas = new List<string>();
    public string Relatorio = "", ObsInternas = "", Encomenda = "", Situacao = "", EmailContacto = "";
    public string TecResp = "";       // bo.tabela2 ("Apelido, Nome") - tecnico responsavel no ecra do PHC
    public decimal TotalVenda;
    public long Chave { get { return (long)Ano * 10000000L + Numero; } }
}

interface IFonteFolhas
{
    List<FolhaPHC> FolhasSeguintes(Marca desde, int max);
    long MaiorNumero(int ano);
    List<DuracaoPHC> Duracoes(DateTime desde);
}

// horas registadas por funcionário e dia numa FO (para a duração real média das intervenções)
class DuracaoPHC { public string Stamp = "", Trab5 = ""; public long ClienteNo; public DateTime Dia; public string Funcionario = ""; public decimal Horas; }

// ---------------------------------------------------------------- artigos e stock (armazem da climatizacao)
class ArtigoPHC
{
    public string Ref = "", Design = "", Unidade = "", Familia = "";
    public bool Inativo, ComSerie, Servico;   // Servico: st.stns (não se conta no armazém)
    public decimal Stock, Reservado, EmGuias, Custo, Pvp;
    // Identifica o estado enviado (para so reenviar quando muda).
    public string Assinatura()
    {
        return string.Join("|", new string[] { Design, Unidade, Familia, Inativo ? "1" : "0", ComSerie ? "S" : "",
            Stock.ToString(CultureInfo.InvariantCulture), Reservado.ToString(CultureInfo.InvariantCulture),
            EmGuias.ToString(CultureInfo.InvariantCulture), Custo.ToString(CultureInfo.InvariantCulture), Pvp.ToString(CultureInfo.InvariantCulture) })
            + (Servico ? "|SV" : "");   // só os serviços mudam de assinatura (os outros não são reenviados)
    }
}

interface IFonteArtigos
{
    // Referencias com alteracoes (ficha, stock ou linhas de FO/guias) desde a data; desde == null: todas as do armazem.
    List<string> ArtigosAlterados(DateTime? desde);
    List<ArtigoPHC> LerArtigos(List<string> refs);
    // Equipamentos com n.º de série que estão no armazém AC (tabela MA: casa = 1, noarm = ArmazemAC)
    List<EquipPHC> EquipamentosEmArmazem();
}

class EquipPHC
{
    public string Serie = "", Ref = "", Design = "", Marca = "", Modelo = "";
    public int Armazem;
    public string Assinatura() { return string.Join("|", new string[] { Ref, Design, Marca, Modelo, Armazem.ToString(CultureInfo.InvariantCulture) }); }
}

// So para testes: artigos num CSV (ref;design;unidade;familia;inactivo;stock;reservado;guias;custo;usrdata).
class FonteCsvArtigos : IFonteArtigos
{
    List<ArtigoPHC> todos = new List<ArtigoPHC>();
    Dictionary<string, DateTime> alt = new Dictionary<string, DateTime>();
    public FonteCsvArtigos(string f)
    {
        string[] ls = File.ReadAllLines(f, Encoding.UTF8);
        for (int i = 1; i < ls.Length; i++)
        {
            string[] v = ls[i].Split(';');
            if (v.Length < 10) continue;
            ArtigoPHC a = new ArtigoPHC();
            a.Ref = v[0]; a.Design = v[1]; a.Unidade = v[2]; a.Familia = v[3]; a.Inativo = v[4] == "1";
            a.Stock = decimal.Parse(v[5], CultureInfo.InvariantCulture); a.Reservado = decimal.Parse(v[6], CultureInfo.InvariantCulture);
            a.EmGuias = decimal.Parse(v[7], CultureInfo.InvariantCulture); a.Custo = decimal.Parse(v[8], CultureInfo.InvariantCulture);
            if (v.Length > 10) a.ComSerie = v[10] == "1";
            if (v.Length > 11 && v[11] != "") a.Pvp = decimal.Parse(v[11], CultureInfo.InvariantCulture);
            todos.Add(a);
            alt[a.Ref] = DateTime.ParseExact(v[9], "yyyy-MM-dd", CultureInfo.InvariantCulture);
        }
    }
    public List<string> ArtigosAlterados(DateTime? desde)
    {
        List<string> l = new List<string>();
        foreach (ArtigoPHC a in todos) if (!desde.HasValue || alt[a.Ref] >= desde.Value) l.Add(a.Ref);
        return l;
    }
    public List<ArtigoPHC> LerArtigos(List<string> refs)
    {
        List<ArtigoPHC> l = new List<ArtigoPHC>();
        foreach (ArtigoPHC a in todos) if (refs.Contains(a.Ref)) l.Add(a);
        return l;
    }
    // equipamentos.csv ao lado dos artigos (serie;ref;design;marca;modelo;armazem)
    public string FicheiroEquip = "";
    public List<EquipPHC> EquipamentosEmArmazem()
    {
        List<EquipPHC> l = new List<EquipPHC>();
        if (FicheiroEquip == "" || !File.Exists(FicheiroEquip)) return l;
        string[] ls = File.ReadAllLines(FicheiroEquip, Encoding.UTF8);
        for (int i = 1; i < ls.Length; i++)
        {
            string[] v = ls[i].Split(';');
            if (v.Length < 6) continue;
            EquipPHC e = new EquipPHC();
            e.Serie = v[0]; e.Ref = v[1]; e.Design = v[2]; e.Marca = v[3]; e.Modelo = v[4]; e.Armazem = int.Parse(v[5]);
            l.Add(e);
        }
        return l;
    }
}

// So para testes: folhas num CSV (separador ;) e linhas noutro.
class FonteCsvFolhas : IFonteFolhas
{
    List<FolhaPHC> todas = new List<FolhaPHC>();

    public FonteCsvFolhas(string f, string fLinhas)
    {
        string[] ls = File.ReadAllLines(f, Encoding.UTF8);
        string[] cab = ls[0].Split(';');
        for (int i = 1; i < ls.Length; i++)
        {
            if (ls[i].Trim() == "") continue;
            string[] v = ls[i].Split(';');
            Dictionary<string, string> d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int k = 0; k < cab.Length; k++) d[cab[k]] = k < v.Length ? v[k] : "";
            FolhaPHC x = new FolhaPHC();
            x.Stamp = d["bostamp"]; x.Numero = long.Parse(d["obrano"]); x.Ano = int.Parse(d["boano"]);
            x.Data = DateTime.ParseExact(d["dataobra"], "yyyy-MM-dd", CultureInfo.InvariantCulture); x.Hora = d["xpdhora"];
            if (d.ContainsKey("dataopen") && d["dataopen"] != "") x.Marcacao = DateTime.ParseExact(d["dataopen"], "yyyy-MM-dd", CultureInfo.InvariantCulture);
            x.ClienteNo = long.Parse(d["no"]); x.Nome = d["nome"]; x.Ncont = d["ncont"]; x.Morada = d["morada"]; x.Local = d["local"];
            x.CodPost = d["codpost"]; x.Telefone = d["telefone"]; x.Tecnico = d["tecnnm"]; x.Contacto = d["trab1"]; x.Tipo = d["trab5"];
            x.Estado = d["tabela1"]; x.Descricao = d["u_davaria"]; x.Fechada = d["fechada"] == "1";
            string tmp;
            if (d.TryGetValue("tabela2", out tmp)) x.TecResp = tmp;
            if (d.TryGetValue("etotaldeb", out tmp) && tmp != "") x.TotalVenda = decimal.Parse(tmp, CultureInfo.InvariantCulture);
            if (d.TryGetValue("u_dinterve", out tmp)) x.Relatorio = tmp;
            if (d.TryGetValue("obstab2", out tmp)) x.ObsInternas = tmp;
            if (d.TryGetValue("obranome", out tmp)) x.Encomenda = tmp;
            if (d.TryGetValue("u_resnego", out tmp)) x.Situacao = tmp;
            x.Criada = DateTime.ParseExact(d["ousrdata"], "yyyy-MM-dd", CultureInfo.InvariantCulture); x.CriadaPor = d["ousrinis"];
            x.AltData = DateTime.ParseExact(d["usrdata"], "yyyy-MM-dd", CultureInfo.InvariantCulture); x.AltHora = d["usrhora"];
            todas.Add(x);
        }
        if (fLinhas != "" && File.Exists(fLinhas))
        {
            string[] ll = File.ReadAllLines(fLinhas, Encoding.UTF8);
            for (int i = 1; i < ll.Length; i++)
            {
                string[] v = ll[i].Split(';');
                if (v.Length < 5) continue;
                FolhaPHC fo = todas.Find(delegate(FolhaPHC z) { return z.Stamp == v[0]; });
                if (fo == null) continue;
                LinhaPHC li = new LinhaPHC();
                li.Ref = v[1]; li.Design = v[2]; li.Qtd = decimal.Parse(v[3], CultureInfo.InvariantCulture); li.Unidade = v[4];
                fo.Linhas.Add(li);
            }
        }
    }

    // tempos.csv: bostamp;data;horas;funcionario   valores.csv: bostamp;data;horas;tipointervencao;tipotecnico;preco;total
    public void Extras(string fTempos, string fValores)
    {
        if (fTempos != "" && File.Exists(fTempos))
            foreach (string l in File.ReadAllLines(fTempos, Encoding.UTF8))
            {
                string[] v = l.Split(';');
                FolhaPHC fo = v.Length >= 4 ? todas.Find(delegate(FolhaPHC z) { return z.Stamp == v[0]; }) : null;
                if (fo == null) continue;
                TempoPHC t = new TempoPHC();
                t.Data = DateTime.ParseExact(v[1], "yyyy-MM-dd", CultureInfo.InvariantCulture); t.Horas = decimal.Parse(v[2], CultureInfo.InvariantCulture); t.Funcionario = v[3];
                fo.Tempos.Add(t);
            }
        if (fValores != "" && File.Exists(fValores))
            foreach (string l in File.ReadAllLines(fValores, Encoding.UTF8))
            {
                string[] v = l.Split(';');
                FolhaPHC fo = v.Length >= 7 ? todas.Find(delegate(FolhaPHC z) { return z.Stamp == v[0]; }) : null;
                if (fo == null) continue;
                ValorPHC x = new ValorPHC();
                x.Data = DateTime.ParseExact(v[1], "yyyy-MM-dd", CultureInfo.InvariantCulture); x.Horas = decimal.Parse(v[2], CultureInfo.InvariantCulture);
                x.TipoIntervencao = v[3]; x.TipoTecnico = v[4]; x.Preco = decimal.Parse(v[5], CultureInfo.InvariantCulture); x.Total = decimal.Parse(v[6], CultureInfo.InvariantCulture);
                fo.Valores.Add(x);
            }
    }

    public List<FolhaPHC> FolhasSeguintes(Marca m, int max)
    {
        List<FolhaPHC> l = todas.FindAll(delegate(FolhaPHC x)
        {
            int a = x.AltData.CompareTo(m.Data); if (a != 0) return a > 0;
            int b = string.CompareOrdinal(x.AltHora, m.Hora); if (b != 0) return b > 0;
            return x.Chave > m.No;
        });
        l.Sort(delegate(FolhaPHC x, FolhaPHC y)
        {
            int a = x.AltData.CompareTo(y.AltData); if (a != 0) return a;
            int b = string.CompareOrdinal(x.AltHora, y.AltHora); if (b != 0) return b;
            return x.Chave.CompareTo(y.Chave);
        });
        return l.GetRange(0, Math.Min(max, l.Count));
    }

    public long MaiorNumero(int ano)
    {
        long n = 0;
        foreach (FolhaPHC x in todas) if (x.Ano == ano && x.Numero > n) n = x.Numero;
        return n;
    }

    public List<DuracaoPHC> Duracoes(DateTime desde)
    {
        List<DuracaoPHC> l = new List<DuracaoPHC>();
        foreach (FolhaPHC f in todas)
            foreach (TempoPHC t in f.Tempos)
                if (t.Data >= desde && t.Horas > 0)
                {
                    DuracaoPHC x = new DuracaoPHC();
                    x.Stamp = f.Stamp; x.ClienteNo = f.ClienteNo; x.Trab5 = f.Tipo; x.Dia = t.Data.Date; x.Funcionario = t.Funcionario; x.Horas = t.Horas;
                    l.Add(x);
                }
        return l;
    }
}

// ---------------------------------------------------------------- regras iguais as da plataforma web
static class Regras
{
    public static string Normalizar(string s)
    {
        string d = (s ?? "").ToLowerInvariant().Normalize(NormalizationForm.FormD);
        StringBuilder sb = new StringBuilder();
        foreach (char c in d)
            if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark) sb.Append(c);
        return sb.ToString().Normalize(NormalizationForm.FormC);
    }

    // Prefixos (2 a 15 letras) de cada palavra: a pesquisa da plataforma usa estes valores.
    public static List<string> Tokens(params string[] textos)
    {
        List<string> l = new List<string>();
        HashSet<string> vistos = new HashSet<string>();
        foreach (string t in textos)
            foreach (string p in Regex.Split(Normalizar(t), "[^a-z0-9]+"))
                for (int i = 2; i <= Math.Min(p.Length, 15); i++)
                {
                    string x = p.Substring(0, i);
                    if (vistos.Add(x)) l.Add(x);
                }
        return l;
    }

    // Devolve o NIF normalizado e o pais; valido=false se nao passar na validacao.
    public static string Nif(string entrada, out string pais, out bool valido)
    {
        string v = Regex.Replace((entrada ?? "").ToUpperInvariant(), @"[\s.\-/]", "");
        pais = ""; valido = false;
        if (v == "") return "";
        string pt = v.StartsWith("PT") ? v.Substring(2) : v;
        if (Regex.IsMatch(pt, @"^\d+$"))
        {
            pais = "PT";
            if (pt.Length != 9 || !Regex.IsMatch(pt, @"^([1235689]|45|7[0-9])")) return pt;
            int soma = 0;
            for (int i = 0; i < 8; i++) soma += (pt[i] - '0') * (9 - i);
            int ctrl = 11 - soma % 11;
            if (ctrl >= 10) ctrl = 0;
            valido = ctrl == pt[8] - '0';
            return pt;
        }
        Match m = Regex.Match(v, @"^([A-Z]{2})([A-Z0-9]{2,13})$");
        if (m.Success && m.Groups[1].Value != "PT" && Regex.IsMatch(m.Groups[2].Value, @"\d"))
        {
            pais = m.Groups[1].Value; valido = true;
            return v;
        }
        return v;
    }
}

// ---------------------------------------------------------------- email (SMTP do Exchange interno)
static class Correio
{
    public static void Enviar(Config cfg, string para, string assunto, string html, string texto)
    {
        Enviar(cfg, para, assunto, html, texto, null);
    }

    // imagens: cid -> PNG (no html: <img src="cid:nome">)
    public static void Enviar(Config cfg, string para, string assunto, string html, string texto, Dictionary<string, byte[]> imagens)
    {
        Enviar(cfg, para, assunto, html, texto, imagens, null);
    }
    // anexos: (nome, tipo MIME, bytes) — ex.: a proposta em PDF
    public static void Enviar(Config cfg, string para, string assunto, string html, string texto, Dictionary<string, byte[]> imagens, List<Tuple<string, string, byte[]>> anexos)
    {
        string servidor = cfg.Get("SmtpServidor", "");
        if (servidor == "") throw new Exception("SmtpServidor em falta no PontePHC.ini.");
        string de = cfg.Get("EmailDe", "noreply@arpuro.pt");
        using (MailMessage m = new MailMessage())
        {
            m.From = new MailAddress(de, cfg.Get("EmailNomeDe", "Arpuro Climatizacao"), Encoding.UTF8);
            foreach (string d in para.Split(new char[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries)) m.To.Add(d.Trim());
            string resp = cfg.Get("EmailResponderPara", "");
            if (resp != "") m.ReplyToList.Add(resp);
            foreach (string d in cfg.Get("EmailCopiaOculta", "").Split(new char[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries)) m.Bcc.Add(d.Trim());
            m.Subject = assunto;
            m.SubjectEncoding = Encoding.UTF8;
            m.BodyEncoding = Encoding.UTF8;
            if (texto != null)
            {
                m.Body = texto;
                m.IsBodyHtml = false;
                if (html != null)
                {
                    AlternateView av = AlternateView.CreateAlternateViewFromString(html, Encoding.UTF8, "text/html");
                    if (imagens != null)
                        foreach (KeyValuePair<string, byte[]> im in imagens)
                        {
                            LinkedResource lr = new LinkedResource(new MemoryStream(im.Value), "image/png");
                            lr.ContentId = im.Key;
                            lr.TransferEncoding = System.Net.Mime.TransferEncoding.Base64;
                            av.LinkedResources.Add(lr);
                        }
                    m.AlternateViews.Add(av);
                }
            }
            else { m.Body = html; m.IsBodyHtml = true; }
            if (anexos != null)
                foreach (Tuple<string, string, byte[]> a in anexos)
                    m.Attachments.Add(new Attachment(new MemoryStream(a.Item3), a.Item1, a.Item2));
            using (SmtpClient c = new SmtpClient(servidor, cfg.GetInt("SmtpPorta", 25)))
            {
                c.EnableSsl = cfg.GetBool("SmtpSsl", false);
                c.Timeout = 30000;
                string u = cfg.Get("SmtpUtilizador", "");
                if (u != "") c.Credentials = new NetworkCredential(u, cfg.GetSegredo("SmtpSenha"));
                else c.UseDefaultCredentials = cfg.GetBool("SmtpCredenciaisWindows", false);
                c.Send(m);
            }
        }
    }
}

// ---------------------------------------------------------------- motor
class Motor
{
    Config cfg;
    IFonteClientes fonte;
    Firestore fs;
    string fMarca, fQuota, fInicio, fEnviados;
    HashSet<long> enviados;
    string ultimoErro = "";

    public Motor(Config c)
    {
        cfg = c;
        string teste = cfg.Caminho("FonteTeste");
        fonte = teste != "" ? (IFonteClientes)new FonteCsv(teste, cfg.GetBool("IgnorarInativos", true)) : new PhcSql(c);
        fMarca = Path.Combine(cfg.Pasta, "estado_clientes.txt");
        fQuota = Path.Combine(cfg.Pasta, "estado_escritas.txt");
        fInicio = Path.Combine(cfg.Pasta, "estado_inicio.txt");
        fEnviados = Path.Combine(cfg.Pasta, "estado_enviados.txt");
        FonteCsv csv = fonte as FonteCsv;
        if (csv != null)
            foreach (string x in cfg.Get("FonteTesteDocumentos", "").Split(',')) { long n; if (long.TryParse(x.Trim(), out n)) csv.ComDocs.Add(n); }
        PhcSql sql = fonte as PhcSql;
        if (sql != null && File.Exists(fInicio))
            sql.Inicio = DateTime.ParseExact(File.ReadAllText(fInicio).Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture);
    }

    public IFonteClientes Fonte { get { return fonte; } }

    IFonteFolhas fonteFolhas;
    string fMarcaFolhas;

    IFonteFolhas FonteFolhas
    {
        get
        {
            if (fonteFolhas == null)
            {
                string teste = cfg.Caminho("FonteTesteFolhas");
                if (teste != "")
                {
                    FonteCsvFolhas csv = new FonteCsvFolhas(teste, cfg.Caminho("FonteTesteLinhas"));
                    csv.Extras(cfg.Caminho("FonteTesteTempos"), cfg.Caminho("FonteTesteValores"));
                    fonteFolhas = csv;
                }
                else fonteFolhas = (IFonteFolhas)fonte;
            }
            return fonteFolhas;
        }
    }

    // ---- folhas de obra: PHC -> plataforma
    static string Tipo(string trab5)
    {
        string t = Regras.Normalizar(trab5);
        if (t.StartsWith("manut")) return "Manutenção";
        if (t.StartsWith("instal")) return "Instalação";
        return "AT";
    }

    // Estado da plataforma a partir do campo tabela1 do PHC (e de o dossier estar fechado = faturado).
    static string Estado(FolhaPHC f, out string motivo)
    {
        motivo = null;
        if (f.Fechada) return "Faturada";
        string e = f.Estado.Trim();
        if (e.StartsWith("5.1")) return "Aguarda NE";
        if (e.StartsWith("5")) return "Conclu\u00edda";   // concluída pelo técnico; a revisão é feita na plataforma (Master)
        if (e.StartsWith("4.1")) { motivo = "Peças"; return "Pendente"; }
        if (e.StartsWith("4.2")) { motivo = "Cliente"; return "Pendente"; }
        if (e.StartsWith("4")) { motivo = "Outro"; return "Pendente"; }
        if (e.StartsWith("3")) return "Em curso";
        return "Agendada";   // 1-Registado, 2-Atribuido, vazio
    }

    // data agendada = «Marcação Cliente» (bo.dataopen); sem marcação, a data do documento
    static DateTime Prevista(FolhaPHC f) { return Juntar(f.Marcacao.Year > 1900 ? f.Marcacao : f.Data, f.Hora); }

    // ordem dos estados: o PHC só faz avançar (Em curso <-> Pendente é permitido)
    static int Ordem(string e)
    {
        switch (e)
        {
            case "Por agendar": return 0; case "Agendada": return 1; case "Em curso": case "Pendente": return 2;
            case "Conclu\u00edda": return 3; case "Revista": return 4; case "Aguarda NE": return 5; case "Faturada": return 6; default: return 9;
        }
    }
    static bool Avanca(string atual, string novo)
    {
        if (novo == atual || novo == "Agendada" || Ordem(atual) >= 6) return false;   // agendar e faturar/anular tratam-se à parte
        return Ordem(novo) > Ordem(atual) || (Ordem(novo) == 2 && Ordem(atual) == 2);
    }
    static int TamanhoLista(Dictionary<string, object> campos, string k)
    {
        object v;
        if (campos == null || !campos.TryGetValue(k, out v)) return 0;
        Dictionary<string, object> a = v as Dictionary<string, object>;
        object av;
        if (a == null || !a.TryGetValue("arrayValue", out av)) return 0;
        Dictionary<string, object> m = av as Dictionary<string, object>;
        object vals;
        if (m == null || !m.TryGetValue("values", out vals)) return 0;
        System.Collections.ICollection c = vals as System.Collections.ICollection;
        return c == null ? 0 : c.Count;
    }

    static DateTime Juntar(DateTime data, string hora)
    {
        TimeSpan t;
        if (TimeSpan.TryParse((hora ?? "").Trim(), out t) && t.TotalHours < 24) return data.Date + t;
        return data.Date.AddHours(9);
    }

    // "Duarte, Paulo" -> "Paulo Duarte"
    public static string NomeNormal(string s)
    {
        s = (s ?? "").Trim();
        int i = s.IndexOf(',');
        return i > 0 ? (s.Substring(i + 1).Trim() + " " + s.Substring(0, i).Trim()).Trim() : s;
    }

    static string NomeTecnico(FolhaPHC f) { return f.TecResp != "" ? NomeNormal(f.TecResp) : f.Tecnico; }

    public static string IdFolha(FolhaPHC f) { return "phc" + "-" + f.Ano + "-" + f.Numero; }

    // nome normalizado -> uid/nome; e chaves TecnicoPHC.<nome no PHC>=<email> no .ini
    Dictionary<string, string[]> MapaTecnicos()
    {
        Dictionary<string, string[]> porNome = new Dictionary<string, string[]>();
        Dictionary<string, string[]> porEmail = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
        foreach (KeyValuePair<string, Dictionary<string, object>> u in fs.Listar("utilizadores"))
        {
            if (Firestore.Valor(u.Value, "ativo") != "true") continue;
            string nome = Firestore.Valor(u.Value, "nome");
            string[] par = new string[] { u.Key, nome };
            porNome[Regex.Replace(Regras.Normalizar(nome), @"\s+", " ").Trim()] = par;
            porEmail[Firestore.Valor(u.Value, "email")] = par;
        }
        foreach (KeyValuePair<string, string> kv in cfg.ComPrefixo("TecnicoPHC."))
        {
            string[] par;
            if (porEmail.TryGetValue(kv.Value.Trim(), out par)) porNome[Regex.Replace(Regras.Normalizar(kv.Key), @"\s+", " ").Trim()] = par;
            else Log.Erro("TecnicoPHC." + kv.Key + ": nao ha utilizador ativo com o email " + kv.Value);
        }
        return porNome;
    }

    public static Documento ConverterFolha(FolhaPHC f, Dictionary<string, string[]> tecnicos)
    {
        Documento d = new Documento();
        d.Id = IdFolha(f);
        string motivo;
        string estado = Estado(f, out motivo);
        string[] tec = null;
        string nomePHC = NomeTecnico(f);
        foreach (string cand in new string[] { NomeNormal(f.TecResp), f.Tecnico })
            if (tec == null && cand != "") tecnicos.TryGetValue(Regex.Replace(Regras.Normalizar(cand), @"\s+", " ").Trim(), out tec);
        string tecUid = tec != null ? tec[0] : "";
        string tecNome = tec != null ? tec[1] : nomePHC;
        f.Tecnico = nomePHC;
        bool semData = f.Data.Year <= 1900;
        if (tecUid == "")
        {
            // Por iniciar e sem tecnico conhecido: fica para atribuir. Restantes: tecnico do PHC so como nome.
            if (estado == "Agendada") estado = "Por agendar";
            else if (f.Tecnico != "") tecUid = "phc:" + f.Tecnico;
            else if (estado == "Em curso" || estado == "Pendente") estado = "Por agendar";
            else tecUid = "phc:sem-tecnico";
        }
        if (semData && estado != "Por agendar") estado = "Por agendar";
        DateTime criada = Juntar(f.Criada, "");

        d.Texto("numero", "FO-" + f.Ano + "-" + f.Numero.ToString("0000"));
        DadosCliente(d, f);
        d.Texto("tipo", Tipo(f.Tipo));
        d.Texto("tecnicoUid", tecUid);
        d.Texto("tecnicoNome", tecNome);
        // data agendada = «Marcação Cliente» (bo.dataopen); sem marcação, a data do documento
        d.Data("dataPrevista", semData ? (DateTime?)null : Prevista(f));
        d.Texto("marcacaoPHC", Prevista(f).ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture));
        d.Texto("descricao", f.Descricao);
        d.Texto("estado", estado);
        Documento h = new Documento();
        h.Texto("estado", estado); h.Nulo("de"); h.Texto("uid", "phc"); h.Texto("nome", "Importada do PHC" + (f.CriadaPor != "" ? " (" + f.CriadaPor + ")" : ""));
        h.Data("em", criada);
        if (motivo != null) h.Texto("motivo", motivo);
        d.ListaMapas("historico", new List<Documento> { h });
        if (estado == "Pendente")
        {
            Documento p = new Documento();
            p.Texto("motivo", motivo); p.Texto("nota", "Estado no PHC: " + f.Estado); p.Nulo("reverEm");
            p.Texto("uid", "phc"); p.Texto("nome", "PHC"); p.Data("em", Juntar(f.AltData, f.AltHora));
            d.Mapa("pendencia", p);
        }
        d.Texto("observacoesTecnico", "");
        d.Data("criadoEm", criada);
        d.Texto("criadoPor", "phc");
        d.Texto("criadoPorNome", "PHC" + (f.CriadaPor != "" ? " (" + f.CriadaPor + ")" : ""));
        d.Data("estadoAlteradoEm", Juntar(f.AltData, f.AltHora));
        d.Data("atualizadoEm", Juntar(f.AltData, f.AltHora));
        d.Texto("atualizadoPor", "phc");
        DadosPHC(d, f);
        return d;
    }

    // Campos que vem sempre do PHC (atualizados tambem em folhas ja importadas). Sem precos.
    static void DadosPHC(Documento d, FolhaPHC f)
    {
        List<Documento> ts = new List<Documento>();
        foreach (TempoPHC t in f.Tempos)
        {
            Documento x = new Documento();
            x.Data("data", t.Data); x.Decimal("horas", t.Horas); x.Texto("funcionario", NomeNormal(t.Funcionario));
            ts.Add(x);
        }
        d.ListaMapas("temposPHC", ts);
        List<Documento> hs = new List<Documento>();
        foreach (KeyValuePair<DateTime, string> h in f.Servico)
        {
            Documento x = new Documento();
            x.Data("em", h.Key); x.Texto("texto", h.Value);
            hs.Add(x);
        }
        d.ListaMapas("historicoPHC", hs);
        d.Lista("tarefasPHC", f.Tarefas);
        d.Texto("relatorioPHC", f.Relatorio);
        d.Texto("observacoesInternasPHC", f.ObsInternas);
        d.Texto("encomendaCliente", f.Encomenda);
        d.Texto("situacaoPHC", f.Situacao);
        d.Texto("emailContacto", f.EmailContacto);
        // pesquisa na plataforma: n.º, cliente, NIF, descricao da avaria (prefixos de 2 a 15 letras, maximo 400)
        List<string> tk = Regras.Tokens("FO-" + f.Ano + "-" + f.Numero.ToString("0000"), f.Numero.ToString(), f.Nome, Regex.Replace(f.Ncont ?? "", @"\D", ""), f.Descricao);
        if (tk.Count > 400) tk = tk.GetRange(0, 400);
        d.Lista("pesquisa", tk);
        d.Texto("origem", "phc");
        d.Texto("phcStamp", f.Stamp);
        d.Inteiro("phcNumero", f.Numero);
        d.Texto("phcEstado", f.Estado);
        d.Bool("phcFechada", f.Fechada);
        List<Documento> ls = new List<Documento>();
        foreach (LinhaPHC l in f.Linhas)
        {
            Documento x = new Documento();
            x.Texto("ref", l.Ref); x.Texto("descricao", l.Design); x.Decimal("qtd", l.Qtd); x.Texto("unidade", l.Unidade); x.Data("data", l.Data);
            ls.Add(x);
        }
        d.ListaMapas("linhasPHC", ls);
    }

    // Valores (precos, totais, valor hora): documento separado que so o Master pode ler (folhas/{id}/privado/phc).
    public static Documento Privado(FolhaPHC f)
    {
        Documento d = new Documento();
        d.Id = IdFolha(f) + "/privado/phc";
        d.Decimal("totalVenda", f.TotalVenda);
        List<Documento> ls = new List<Documento>();
        foreach (LinhaPHC l in f.Linhas)
        {
            Documento x = new Documento();
            x.Texto("ref", l.Ref); x.Texto("descricao", l.Design); x.Decimal("qtd", l.Qtd); x.Decimal("preco", l.Preco); x.Decimal("total", l.Total); x.Data("data", l.Data);
            ls.Add(x);
        }
        d.ListaMapas("linhas", ls);
        List<Documento> vs = new List<Documento>();
        foreach (ValorPHC v in f.Valores)
        {
            Documento x = new Documento();
            x.Data("data", v.Data); x.Decimal("horas", v.Horas); x.Texto("tipoIntervencao", v.TipoIntervencao); x.Texto("tipoTecnico", v.TipoTecnico);
            x.Decimal("preco", v.Preco); x.Decimal("total", v.Total);
            vs.Add(x);
        }
        d.ListaMapas("valorHora", vs);
        return d;
    }

    // Folha fechada/faturada no PHC: o material registado na plataforma deixa de contar como reservado (artigos.resFolhas).
    // a = campos da folha já convertidos (EscritaTeste.FS).
    void LibertarReservas(Dictionary<string, object> a)
    {
        object mt; a.TryGetValue("materiais", out mt);
        Dictionary<string, decimal> mov = new Dictionary<string, decimal>();
        List<object> lm = mt as List<object>;
        if (lm == null) return;
        foreach (object o in lm)
        {
            Dictionary<string, object> x = o as Dictionary<string, object>;
            if (x == null) continue;
            string art = x.ContainsKey("artigoId") ? Convert.ToString(x["artigoId"]) : "";
            decimal q = x.ContainsKey("qtd") && x["qtd"] is decimal ? (decimal)x["qtd"] : 0m;
            if (art != "" && q != 0) mov[art] = (mov.ContainsKey(art) ? mov[art] : 0m) + q;
        }
        List<Documento> arts = new List<Documento>();
        foreach (KeyValuePair<string, decimal> kv in mov) { Documento ad = new Documento { Id = kv.Key }; ad.Incrementar("resFolhas", -kv.Value); arts.Add(ad); }
        if (arts.Count > 0) fs.Gravar("artigos", arts);
    }

    // FO gravada pela PontePHC (produção): encontra a folha da plataforma (campo phc.bostamp) e devolve-lhe o estado do PHC.
    // Fechada/faturada no PHC -> «Faturada» na plataforma, e o material deixa de estar reservado na plataforma (resFolhas).
    // /fo N [ANO] [enviar]: mostra o que a ponte lê do PHC para uma FO e o que está na plataforma; com «enviar», atualiza já.
    // Correção da mão de obra (16/12/2026): equipa pelo horário e preços como no PHC (horas da FO no dia: até 1 h A_hora, até 2 h
    // A_hora1, mais Preco_hora; sem linha de deslocação). Lista as folhas com tempos da plataforma e, com «aplicar», marca as que
    // ainda estão abertas no PHC para a ponte voltar a escrever as linhas de serviço (no ciclo normal de escrita).
    public List<string> CorrigirMO(bool aplicar)
    {
        List<string> o = new List<string>();
        if (fs == null) fs = new Firestore(cfg);
        // faturadas não se mexem: nem se leem. Só os campos precisos (as folhas do PHC são muitas e grandes).
        string[] estados = { "Em curso", "Pendente", "Concluída", "Revista", "Aguarda NE" };
        string[] campos = { "numero", "clienteNome", "tempos", "phcFechada", "nePedidaEm" };
        List<Documento> marcar = new List<Documento>();
        int nAfet = 0;
        foreach (string est in estados)
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarSel("folhas", Firestore.FiltroIgual("estado", est), campos, 1000))
            {
                object tv;
                if (!kv.Value.TryGetValue("tempos", out tv)) continue;
                List<object> lt = EscritaTeste.FS(tv) as List<object>;
                if (lt == null || lt.Count < 1) continue;
                List<Dictionary<string, object>> tempos = new List<Dictionary<string, object>>();
                foreach (object x in lt) { Dictionary<string, object> m = x as Dictionary<string, object>; if (m != null) tempos.Add(m); }
                Dictionary<DateTime, int> porDia = new Dictionary<DateTime, int>();
                foreach (EscritaTeste.GrupoTempo g in EscritaTeste.GruposTempos(tempos)) { int c; porDia.TryGetValue(g.Dia, out c); porDia[g.Dia] = c + g.Registos; }
                List<string> dias = new List<string>();
                foreach (KeyValuePair<DateTime, int> d in porDia) if (d.Value >= 1) dias.Add(d.Key.ToString("dd-MM"));
                if (dias.Count == 0) continue;
                nAfet++;
                string num = Firestore.Valor(kv.Value, "numero");
                object fc; bool fechada = kv.Value.TryGetValue("phcFechada", out fc) && EscritaTeste.FS(fc) is bool && (bool)EscritaTeste.FS(fc);
                object np; bool nePedida = est == "Aguarda NE" || (kv.Value.TryGetValue("nePedidaEm", out np) && EscritaTeste.FS(np) is DateTime);
                bool podeEscrever = !fechada && !nePedida;
                o.Add((podeEscrever ? "  corrigir  " : nePedida ? "  NAO MEXE  " : "  A MAO     ") + num + " · " + est + " · " + Firestore.Valor(kv.Value, "clienteNome") + " · dias " + string.Join(", ", dias.ToArray())
                      + (podeEscrever ? "" : nePedida ? " · NE ja pedida ao cliente: fica com os valores enviados" : " · ja faturada/fechada no PHC: nao se mexe"));
                if (podeEscrever)
                {
                    Documento d = new Documento { Id = kv.Key };
                    d.Data("atualizadoEm", DateTime.Now); d.Texto("atualizadoPor", "correcao-mo");
                    marcar.Add(d);
                }
            }
        o.Insert(0, nAfet + " folhas com tempos registados na plataforma (" + marcar.Count + " a corrigir; faturadas e com NE pedida nao se mexem):");
        if (aplicar && marcar.Count > 0)
        {
            for (int i = 0; i < marcar.Count; i += 20) fs.Gravar("folhas", marcar.GetRange(i, Math.Min(20, marcar.Count - i)));
            o.Add(marcar.Count + " folhas marcadas: a ponte volta a escrever as linhas de servico no PHC nos proximos ciclos (20 de cada vez).");
        }
        else if (marcar.Count > 0) o.Add("Nada foi alterado. Para corrigir as abertas: PontePHC.exe /corrigir-mo aplicar");
        return o;
    }

    // Folhas abertas na plataforma que já estão fechadas (faturadas) no PHC -> «Faturada». A sincronização normal só vê as FO cujo
    // registo foi alterado no PHC; quando a fatura fecha a FO sem lhe mexer na data de alteração, a folha ficava «Concluída».
    // Corre de 30 em 30 min (só lê o n.º e o estado das folhas abertas) e com /fechadas [aplicar].
    DateTime proxFechadas = DateTime.MinValue;
    public void CicloFechadas()
    {
        if (DateTime.Now < proxFechadas) return;
        proxFechadas = DateTime.Now.AddMinutes(cfg.GetInt("FechadasMinutos", 30));
        try { foreach (string v in Fechadas(true)) if (v.StartsWith("  ")) Log.Info("Fechadas no PHC:" + v); }
        catch (Exception e) { Log.Erro("Fechadas no PHC: " + e.Message); }
    }
    public List<string> Fechadas(bool aplicar)
    {
        List<string> o = new List<string>();
        PhcSql sql = FonteFolhas as PhcSql;
        if (sql == null) { o.Add("So funciona com o SQL do PHC."); return o; }
        if (fs == null) fs = new Firestore(cfg);
        string[] estados = { "Agendada", "Em curso", "Pendente", "Concluída", "Revista", "Aguarda NE" };
        Dictionary<long, KeyValuePair<string, string>> porNum = new Dictionary<long, KeyValuePair<string, string>>();   // ano*1e6 + n.º -> (id, estado)
        foreach (string est in estados)
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarSel("folhas", Firestore.FiltroIgual("estado", est), new[] { "numero" }, 3000))
            {
                // «FO-AAAA-NNNN»: só conta se o ano e o n.º baterem com a FO do PHC
                System.Text.RegularExpressions.Match mm = System.Text.RegularExpressions.Regex.Match(Firestore.Valor(kv.Value, "numero"), "^FO-(\\d{4})-(\\d+)$");
                if (!mm.Success) continue;
                long n = long.Parse(mm.Groups[2].Value), ano = long.Parse(mm.Groups[1].Value);
                if (n > 0) porNum[ano * 1000000L + n] = new KeyValuePair<string, string>(kv.Key, est);
            }
        List<long> nums = new List<long>();
        foreach (long ch in porNum.Keys) if (!nums.Contains(ch % 1000000L)) nums.Add(ch % 1000000L);
        HashSet<long> fechadas = new HashSet<long>();
        foreach (long ch in sql.FOsFechadas(nums)) if (porNum.ContainsKey(ch)) fechadas.Add(ch);
        o.Add(porNum.Count + " folhas abertas na plataforma; " + fechadas.Count + " ja fechadas (faturadas) no PHC.");
        List<string> ids = new List<string>();
        foreach (long n in fechadas) { o.Add("  FO " + (n % 1000000L) + "/" + (n / 1000000L) + " · " + porNum[n].Value + " -> Faturada"); ids.Add(porNum[n].Key); }
        if (!aplicar || ids.Count == 0) { if (ids.Count > 0) o.Add("Nada foi alterado. Para passar a Faturada: PontePHC.exe /fechadas aplicar"); return o; }
        for (int i = 0; i < ids.Count; i += 20)
        {
            List<string> parte = ids.GetRange(i, Math.Min(20, ids.Count - i));
            Dictionary<string, Dictionary<string, object>> docs = fs.LerVarios("folhas", parte);
            List<Documento> l = new List<Documento>();
            foreach (string id in parte)
            {
                Dictionary<string, object> atual;
                if (!docs.TryGetValue(id, out atual)) continue;
                string est = Firestore.Valor(atual, "estado");
                if (est == "Faturada" || est == "Anulada") continue;
                Documento d = new Documento { Id = id };
                d.Texto("estado", "Faturada"); d.Bool("phcFechada", true); d.Nulo("pendencia");
                Documento h = new Documento();
                h.Texto("estado", "Faturada"); h.Texto("de", est); h.Texto("uid", "phc"); h.Texto("nome", "PHC (faturada)"); h.Data("em", DateTime.Now);
                d.Acrescentar("historico", h);
                d.HoraServidor("estadoAlteradoEm");
                l.Add(d);
                Dictionary<string, object> conv = new Dictionary<string, object>();
                foreach (KeyValuePair<string, object> c in atual) conv[c.Key] = EscritaTeste.FS(c.Value);
                try { LibertarReservas(conv); } catch (Exception e) { Log.Erro("Reservas da folha " + id + ": " + e.Message); }
            }
            if (l.Count > 0) { fs.Gravar("folhas", l); ContarEscritas(l.Count); }
        }
        o.Add(ids.Count + " folhas passadas a Faturada.");
        return o;
    }

    public List<string> DiagnosticoFO(long num, int ano, bool enviar)
    {
        List<string> o = new List<string>();
        PhcSql sql = FonteFolhas as PhcSql;
        if (sql == null) { o.Add("So funciona com o SQL do PHC."); return o; }
        sql.SoNumero = num; sql.SoAno = ano;
        List<FolhaPHC> l;
        try { l = sql.FolhasSeguintes(new Marca(), 1); } finally { sql.SoNumero = 0; }
        if (l.Count == 0) { o.Add("FO " + num + "/" + ano + " nao encontrada no PHC (serie " + cfg.GetInt("SerieFolhas", 114) + ")."); return o; }
        FolhaPHC f = l[0];
        bool daPonte = (f.CriadaPor ?? "").Trim().ToUpperInvariant() == "PONTE";
        o.Add("PHC: FO " + f.Numero + "/" + f.Ano + " · stamp " + f.Stamp + " · criada por «" + f.CriadaPor + "»" + (daPonte ? " (pela ponte: folha da plataforma)" : " (importada como phc-)"));
        o.Add("  cliente " + f.ClienteNo + " " + f.Nome + " · estado «" + f.Estado + "»" + (f.Fechada ? " · fechada" : "") + " · alterada " + f.AltData.ToString("dd-MM-yyyy") + " " + f.AltHora);
        o.Add("  contacto «" + f.Contacto + "» · telefone «" + f.Telefone + "» · email «" + f.EmailContacto + "»");
        o.Add("  registo de tempos (U_NWRegistoTempos): " + f.Tempos.Count);
        foreach (TempoPHC t in f.Tempos) o.Add("    " + t.Data.ToString("dd-MM-yyyy") + " · " + t.Horas.ToString(CultureInfo.InvariantCulture) + " h · " + t.Funcionario);
        o.Add("  linhas (bi): " + f.Linhas.Count);
        foreach (LinhaPHC li in f.Linhas) o.Add("    " + li.Ref + " · " + li.Design + " · " + li.Qtd.ToString(CultureInfo.InvariantCulture) + " " + li.Unidade + (li.Data.HasValue ? " · " + li.Data.Value.ToString("dd-MM-yyyy") : ""));
        if (fs == null) fs = new Firestore(cfg);
        string id = null; Dictionary<string, object> atual = null;
        if (daPonte)
        {
            List<KeyValuePair<string, Dictionary<string, object>>> r = fs.Consultar("folhas", "phc.bostamp", f.Stamp, 1);
            if (r.Count > 0) { id = r[0].Key; atual = r[0].Value; }
        }
        else
        {
            id = IdFolha(f);
            Dictionary<string, Dictionary<string, object>> e = fs.LerVarios("folhas", new List<string> { id });
            if (e.ContainsKey(id)) atual = e[id];
        }
        if (atual == null) { o.Add("Plataforma: nao encontrei a folha" + (id != null ? " " + id : " com este bostamp") + "."); return o; }
        o.Add("Plataforma: folhas/" + id + " · " + Firestore.Valor(atual, "numero") + " · temposPHC: " + TamanhoLista(atual, "temposPHC") + " · tempos da plataforma: " + TamanhoLista(atual, "tempos"));
        if (enviar)
        {
            if (daPonte) VoltarFolhaPonte(f);
            else fs.Gravar("folhas", new List<Documento> { AtualizarFolha(f, atual), Privado(f) });
            o.Add("Enviado: a folha foi atualizada na plataforma.");
        }
        return o;
    }

    int VoltarFolhaPonte(FolhaPHC f)
    {
        List<KeyValuePair<string, Dictionary<string, object>>> r = fs.Consultar("folhas", "phc.bostamp", f.Stamp, 1);
        if (r.Count == 0) return 0;
        string id = r[0].Key;
        Dictionary<string, object> a = new Dictionary<string, object>();
        foreach (KeyValuePair<string, object> c in r[0].Value) a[c.Key] = EscritaTeste.FS(c.Value);
        string estado = a.ContainsKey("estado") ? Convert.ToString(a["estado"]) : "";
        List<Documento> docs = new List<Documento>();
        Documento d = new Documento { Id = id };
        d.Texto("phcEstado", f.Estado ?? ""); d.Bool("phcFechada", f.Fechada); d.Inteiro("phcNumero", f.Numero);
        // horas registadas diretamente no PHC (NetWorker) nesta FO: a ponte nunca escreve no registo de tempos, por isso são todas de fora
        List<Documento> ts = new List<Documento>();
        foreach (TempoPHC t in f.Tempos)
        {
            Documento x = new Documento();
            x.Data("data", t.Data); x.Decimal("horas", t.Horas); x.Texto("funcionario", NomeNormal(t.Funcionario));
            ts.Add(x);
        }
        d.ListaMapas("temposPHC", ts);
        if (f.Fechada && estado != "Faturada" && estado != "Anulada")
        {
            d.Texto("estado", "Faturada");
            d.Nulo("pendencia");
            Documento h = new Documento();
            h.Texto("estado", "Faturada"); h.Texto("de", estado); h.Texto("uid", "phc"); h.Texto("nome", "PHC (FO fechada/faturada)");
            h.Data("em", DateTime.Now);
            d.Acrescentar("historico", h);
            d.HoraServidor("estadoAlteradoEm");
            LibertarReservas(a);
        }
        docs.Add(d);
        Documento pv = Privado(f); pv.Id = id + "/privado/phc";
        docs.Add(pv);
        fs.Gravar("folhas", docs);
        return 1;
    }

    // Folha que ja existe na plataforma: so dados do PHC; se foi faturada no PHC, passa a Faturada.
    // Cliente da FO (n.º, nome, NIF, morada da obra, contacto). clientePHC guarda «n.º|nome» do PHC para saber quando muda.
    static string ChaveCliente(FolhaPHC f) { return f.ClienteNo + (f.ClienteEstab != 0 ? "/" + f.ClienteEstab : "") + "|" + (f.Nome ?? "").Trim(); }
    static void DadosCliente(Documento d, FolhaPHC f)
    {
        string pais; bool ok;
        d.Texto("clienteId", f.IdCliente);
        d.Texto("clienteNome", f.Nome != "" ? f.Nome : "(sem nome)");
        d.Texto("clienteNif", Regras.Nif(f.Ncont, out pais, out ok));
        d.Texto("morada", (f.Morada ?? "").Replace("|", ", ").Trim());
        d.Texto("codigoPostal", Regex.Match(f.CodPost ?? "", @"\d{4}-\d{3}").Value);
        d.Texto("localidade", f.Local);
        d.Texto("contacto", f.Contacto);
        d.Texto("telefone", f.Telefone);
        d.Texto("clientePHC", ChaveCliente(f));
    }

    static Documento AtualizarFolha(FolhaPHC f, Dictionary<string, object> atual)
    {
        Documento d = new Documento();
        d.Id = IdFolha(f);
        DadosPHC(d, f);
        // Cliente trocado (ou renomeado) no PHC depois de a folha ter sido importada: a plataforma acompanha.
        string cliAnt = Firestore.Valor(atual, "clientePHC");
        bool mudouCliente = cliAnt != ""
            ? cliAnt != ChaveCliente(f)
            : Firestore.Valor(atual, "clienteId") != f.IdCliente || Firestore.Valor(atual, "clienteNome") != (f.Nome != "" ? f.Nome : "(sem nome)");
        if (mudouCliente)
        {
            DadosCliente(d, f);
            Log.Info("Folha " + d.Id + ": cliente no PHC passou a " + f.ClienteNo + " " + f.Nome + " (era " + Firestore.Valor(atual, "clienteNome") + ")");
        }
        else
        {
            if (cliAnt == "") d.Texto("clientePHC", ChaveCliente(f));
            // contacto e telefone acompanham o PHC (a plataforma grava os seus no PHC, bo2)
            if (Firestore.Valor(atual, "contacto") != (f.Contacto ?? "")) d.Texto("contacto", f.Contacto ?? "");
            if (Firestore.Valor(atual, "telefone") != (f.Telefone ?? "")) d.Texto("telefone", f.Telefone ?? "");
        }
        // Data agendada no PHC («Marcação Cliente» + hora). Só substitui a da plataforma quando a marcação muda no PHC;
        // um reagendamento feito na plataforma mantém-se até haver nova marcação no PHC.
        DateTime prev = Prevista(f);
        string marcNova = prev.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture);
        string marcAnt = Firestore.Valor(atual, "marcacaoPHC");
        bool mudar;
        if (marcAnt != "") mudar = marcAnt != marcNova;
        else
        {
            // folhas enviadas antes desta versão: corrige se a data ainda é a do documento (não foi reagendada na plataforma)
            DateTime cur;
            string s = Firestore.Valor(atual, "dataPrevista");
            mudar = s != "" && DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out cur)
                && cur == Juntar(f.Data, f.Hora).ToUniversalTime();
        }
        if (mudar && f.Data.Year > 1900) d.Data("dataPrevista", prev);
        d.Texto("marcacaoPHC", marcNova);
        string estadoAtual = Firestore.Valor(atual, "estado");
        string motivo;
        string novo = Estado(f, out motivo);
        // Enquanto a NetWorker estiver em uso, o estado acompanha o PHC quando este muda — só para a frente
        // (nunca desfaz o que foi revisto, pedido NE ou faturado na plataforma). As folhas importadas como «Revista»
        // pelas versões antigas (5-Concluído) e nunca mexidas na plataforma voltam a «Concluída» (por rever).
        bool mudouPHC = Firestore.Valor(atual, "phcEstado").Trim() != (f.Estado ?? "").Trim();
        bool legadoRevista = estadoAtual == "Revista" && novo == "Conclu\u00edda" && TamanhoLista(atual, "historico") == 1;
        if (!f.Fechada && (legadoRevista || (mudouPHC && Avanca(estadoAtual, novo))))
        {
            d.Texto("estado", novo);
            Documento h = new Documento();
            h.Texto("estado", novo); h.Texto("de", estadoAtual); h.Texto("uid", "phc"); h.Texto("nome", "PHC (" + (f.Estado ?? "").Trim() + ")");
            h.Data("em", DateTime.Now);
            if (motivo != null) h.Texto("motivo", motivo);
            d.Acrescentar("historico", h);
            d.HoraServidor("estadoAlteradoEm");
            if (novo == "Pendente")
            {
                Documento p = new Documento();
                p.Texto("motivo", motivo); p.Texto("nota", "Estado no PHC: " + f.Estado); p.Nulo("reverEm");
                p.Texto("uid", "phc"); p.Texto("nome", "PHC"); p.Data("em", Juntar(f.AltData, f.AltHora));
                d.Mapa("pendencia", p);
            }
            else if (estadoAtual == "Pendente") d.Nulo("pendencia");
            // fora de «Por agendar» a folha precisa de técnico e data
            if (Firestore.Valor(atual, "tecnicoUid") == "")
            {
                string nome = NomeTecnico(f);
                d.Texto("tecnicoUid", "phc:" + (nome != "" ? nome : "sem-tecnico"));
                d.Texto("tecnicoNome", nome);
            }
            if (Firestore.Valor(atual, "dataPrevista") == "" && !mudar) d.Data("dataPrevista", prev);
        }
        if (f.Fechada && estadoAtual != "Faturada")
        {
            d.Texto("estado", "Faturada");
            d.Nulo("pendencia");
            Documento h = new Documento();
            h.Texto("estado", "Faturada"); h.Texto("de", estadoAtual); h.Texto("uid", "phc"); h.Texto("nome", "PHC (faturada)");
            h.Data("em", DateTime.Now);
            d.Acrescentar("historico", h);
            d.HoraServidor("estadoAlteradoEm");
        }
        return d;
    }

    public int CicloFolhas()
    {
        if (!cfg.GetBool("ImportarFolhas", false)) return 0;
        int enviados = 0;
        bool sim = cfg.Simular || cfg.GetBool("SimularFolhas", false);
        try
        {
            if (fs == null && !sim) fs = new Firestore(cfg);
            fMarcaFolhas = Path.Combine(cfg.Pasta, "estado_folhas.txt");
            int lote = Math.Min(240, Math.Max(1, cfg.GetInt("LoteFolhas", 200)));   // 2 escritas por folha (folha + privado); maximo 500 por pedido
            int limite = cfg.GetInt("MaxEscritasPorDia", 15000);
            Marca m = Marca.Ler(fMarcaFolhas);
            Dictionary<string, string[]> tecnicos = sim ? new Dictionary<string, string[]>() : MapaTecnicos();
            HashSet<int> anos = new HashSet<int>();
            while (true)
            {
                int livres = limite - EscritasHoje();
                if (livres <= 0) { Log.Info("Limite diario de escritas atingido; as folhas continuam amanha."); break; }
                List<FolhaPHC> lTodas = FonteFolhas.FolhasSeguintes(m, Math.Min(lote, livres));
                if (lTodas.Count == 0) break;
                // FO criadas pela PontePHC (produção): pertencem a uma folha da plataforma — não se importam como «phc-…»;
                // só voltam o estado do PHC (faturada/fechada) e os valores (para o Master).
                List<FolhaPHC> l = new List<FolhaPHC>();
                foreach (FolhaPHC f in lTodas)
                {
                    if ((f.CriadaPor ?? "").Trim().ToUpperInvariant() == "PONTE") { if (!sim) enviados += VoltarFolhaPonte(f); anos.Add(f.Ano); }
                    else l.Add(f);
                }
                if (l.Count == 0)
                {
                    FolhaPHC u0 = lTodas[lTodas.Count - 1];
                    m.Data = u0.AltData; m.Hora = u0.AltHora; m.No = u0.Chave;
                    if (!sim) m.Gravar(fMarcaFolhas);
                    if (lTodas.Count < Math.Min(lote, livres)) break;
                    continue;
                }
                List<string> ids = new List<string>();
                foreach (FolhaPHC f in l) ids.Add(IdFolha(f));
                Dictionary<string, Dictionary<string, object>> existentes = sim ? new Dictionary<string, Dictionary<string, object>>() : fs.LerVarios("folhas", ids);
                List<Documento> docs = new List<Documento>();
                int novas = 0;
                foreach (FolhaPHC f in l)
                {
                    Dictionary<string, object> atual;
                    if (existentes.TryGetValue(IdFolha(f), out atual))
                    {
                        docs.Add(AtualizarFolha(f, atual));
                        // fechada no PHC agora: o material registado na plataforma deixa de estar reservado nela
                        if (!sim && f.Fechada && Firestore.Valor(atual, "estado") != "Faturada" && Firestore.Valor(atual, "estado") != "Anulada")
                        {
                            Dictionary<string, object> conv = new Dictionary<string, object>();
                            foreach (KeyValuePair<string, object> c in atual) conv[c.Key] = EscritaTeste.FS(c.Value);
                            try { LibertarReservas(conv); } catch (Exception e) { Log.Erro("Reservas da folha " + IdFolha(f) + ": " + e.Message); }
                        }
                    }
                    else { docs.Add(ConverterFolha(f, tecnicos)); novas++; }
                    anos.Add(f.Ano);
                }
                foreach (FolhaPHC f in l) docs.Add(Privado(f));
                if (sim) foreach (Documento d in docs) Log.Info("SIMULACAO: enviaria folhas/" + d.Id);
                else { fs.Gravar("folhas", docs); ContarEscritas(docs.Count); }
                FolhaPHC u = lTodas[lTodas.Count - 1];
                m.Data = u.AltData; m.Hora = u.AltHora; m.No = u.Chave;
                if (!sim) m.Gravar(fMarcaFolhas);
                enviados += l.Count;
                Log.Info((sim ? "SIMULACAO: " : "") + l.Count + " folhas (" + novas + " novas). Marca: " + m);
                if (lTodas.Count < Math.Min(lote, livres)) break;
                if (sim && enviados >= 1000) break;
            }
            // A numeracao da plataforma continua a do PHC (ano corrente).
            int ano = DateTime.Today.Year;
            if (!sim && anos.Contains(ano)) AcertarContador(ano);
        }
        catch (Exception e)
        {
            Log.Erro("Falha na importacao de folhas: " + e.GetType().Name + ": " + e.Message + (enviados > 0 ? " (" + enviados + " enviadas antes da falha)" : ""));
            ultimoErro = e.Message;
        }
        return enviados;
    }

    // ---- artigos: PHC -> artigos/{id} (sem precos) + artigos/{id}/privado/custo (so Master)
    IFonteArtigos fonteArtigos;
    IFonteArtigos FonteArtigos
    {
        get
        {
            if (fonteArtigos == null)
            {
                string teste = cfg.Caminho("FonteTesteArtigos");
                if (teste != "") { FonteCsvArtigos fc = new FonteCsvArtigos(teste); fc.FicheiroEquip = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(teste)), "equipamentos.csv"); fonteArtigos = fc; }
                else fonteArtigos = new PhcSql(cfg);
            }
            return fonteArtigos;
        }
    }

    // Id do documento: a referencia, com os caracteres que o Firestore nao aceita trocados por ~XX.
    public static string IdArtigo(string r)
    {
        StringBuilder sb = new StringBuilder();
        foreach (char ch in r.Trim())
            if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_' || ch == '.') sb.Append(ch);
            else sb.Append('~').Append(((int)ch).ToString("X2"));
        string id = sb.ToString();
        return id == "." || id == ".." || id == "" ? "~" + id : id;
    }

    // id do n.º de série igual ao da plataforma (idSerie em core.js): maiúsculas, sem espaços, outros caracteres → ~XX
    public static string IdSerie(string sr)
    {
        StringBuilder b = new StringBuilder();
        foreach (char ch in (sr ?? "").ToUpperInvariant())
        {
            if (char.IsWhiteSpace(ch)) continue;
            if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '.' || ch == '_' || ch == '-') b.Append(ch);
            else b.Append('~').Append(((int)ch).ToString("X2"));
        }
        return b.ToString();
    }

    // ---- equipamentos com n.º de série no armazém AC (MA) → equipamentos/{idSerie}: a plataforma encontra o artigo pelo n.º de série
    // Fornecedores (tabela FL do PHC) -> fornecedores/{no}, para as compras de material. A cada 6 horas; só envia o que mudou.
    DateTime proxFornecedores = DateTime.MinValue;
    public int CicloFornecedores(bool ja)
    {
        PhcSql sql = FonteArtigos as PhcSql;
        if (sql == null || !cfg.GetBool("ImportarArtigos", false)) return 0;
        if (!ja && DateTime.Now < proxFornecedores) return 0;
        proxFornecedores = DateTime.Now.AddHours(6);
        bool sim = cfg.Simular || cfg.GetBool("SimularArtigos", false);
        try
        {
            if (fs == null && !sim) fs = new Firestore(cfg);
            string fCache = Path.Combine(cfg.Pasta, "estado_fornecedores.txt");
            Dictionary<string, string> cache = new Dictionary<string, string>(StringComparer.Ordinal);
            if (File.Exists(fCache))
                foreach (string ln in File.ReadAllLines(fCache, Encoding.UTF8)) { int k = ln.IndexOf('\t'); if (k > 0) cache[ln.Substring(0, k)] = ln.Substring(k + 1); }
            List<Documento> docs = new List<Documento>();
            StringBuilder sb = new StringBuilder();
            foreach (string[] f in sql.LerFornecedores())
            {
                string ass = string.Join("|", f);
                sb.Append(f[0]).Append('\t').Append(ass).Append("\r\n");
                string a0;
                if (cache.TryGetValue(f[0], out a0) && a0 == ass) continue;
                Documento d = new Documento { Id = f[0] };
                long no; long.TryParse(f[0], out no);
                d.Inteiro("no", no); d.Texto("nome", f[1]); d.Texto("nif", Regex.Replace(f[2], @"\D", "")); d.Texto("morada", f[3]); d.Texto("local", f[4]); d.Texto("codpost", f[5]);
                d.Lista("pesquisa", Regras.Tokens(f[1], f[2], f[4]));
                docs.Add(d);
            }
            if (docs.Count == 0) { File.WriteAllText(fCache, sb.ToString(), Encoding.UTF8); return 0; }
            if (sim) { Log.Info("SIMULACAO: " + docs.Count + " fornecedores a enviar."); return docs.Count; }
            for (int i = 0; i < docs.Count; i += 200) fs.Gravar("fornecedores", docs.GetRange(i, Math.Min(200, docs.Count - i)));
            ContarEscritas(docs.Count);
            File.WriteAllText(fCache, sb.ToString(), Encoding.UTF8);
            Log.Info("Fornecedores: " + docs.Count + " enviados.");
            return docs.Count;
        }
        catch (Exception e) { Log.Erro("Falha nos fornecedores: " + e.Message); return 0; }
    }

    public int CicloEquipamentos()
    {
        if (!cfg.GetBool("ImportarArtigos", false) || FonteArtigos == null) return 0;
        bool sim = cfg.Simular || cfg.GetBool("SimularArtigos", false);
        try
        {
            if (fs == null && !sim) fs = new Firestore(cfg);
            string fCache = Path.Combine(cfg.Pasta, "estado_equipamentos.txt");
            Dictionary<string, string> cache = new Dictionary<string, string>(StringComparer.Ordinal);
            if (File.Exists(fCache))
                foreach (string ln in File.ReadAllLines(fCache, Encoding.UTF8)) { int k = ln.IndexOf('\t'); if (k > 0) cache[ln.Substring(0, k)] = ln.Substring(k + 1); }
            Dictionary<string, EquipPHC> atuais = new Dictionary<string, EquipPHC>(StringComparer.Ordinal);
            foreach (EquipPHC e in FonteArtigos.EquipamentosEmArmazem()) { string id = IdSerie(e.Serie); if (id.Length >= 3) atuais[id] = e; }
            List<Documento> docs = new List<Documento>();
            foreach (KeyValuePair<string, EquipPHC> kv in atuais)
            {
                string ass;
                if (cache.TryGetValue(kv.Key, out ass) && ass == kv.Value.Assinatura()) continue;
                EquipPHC e = kv.Value;
                Documento d = new Documento();
                d.Id = kv.Key;
                d.Texto("serie", e.Serie.Trim()); d.Texto("ref", e.Ref); d.Texto("artigoId", IdArtigo(e.Ref)); d.Texto("design", e.Design);
                d.Texto("marca", e.Marca); d.Texto("modelo", e.Modelo); d.Inteiro("armazem", e.Armazem); d.Bool("emArmazem", true);
                docs.Add(d);
            }
            List<string> sairam = new List<string>();
            foreach (string id in cache.Keys) if (!atuais.ContainsKey(id)) sairam.Add(id);
            if (docs.Count + sairam.Count == 0) return 0;
            int limite = cfg.GetInt("MaxEscritasPorDia", 15000);
            if (EscritasHoje() + docs.Count + sairam.Count > limite) { Log.Info("Limite diario de escritas atingido; os equipamentos continuam amanha."); return 0; }
            if (sim) { Log.Info("SIMULACAO: " + docs.Count + " equipamentos em armazem a enviar, " + sairam.Count + " a retirar."); return docs.Count; }
            for (int i = 0; i < docs.Count; i += 200) fs.Gravar("equipamentos", docs.GetRange(i, Math.Min(200, docs.Count - i)));
            for (int i = 0; i < sairam.Count; i += 200) fs.Apagar("equipamentos", sairam.GetRange(i, Math.Min(200, sairam.Count - i)));
            ContarEscritas(docs.Count + sairam.Count);
            StringBuilder sb = new StringBuilder();
            foreach (KeyValuePair<string, EquipPHC> kv in atuais) sb.Append(kv.Key).Append('\t').Append(kv.Value.Assinatura()).Append("\r\n");
            File.WriteAllText(fCache, sb.ToString(), Encoding.UTF8);
            Log.Info("Equipamentos em armazem: " + docs.Count + " enviados, " + sairam.Count + " retirados (" + atuais.Count + " no armazem " + cfg.GetInt("ArmazemAC", 99) + ").");
            return docs.Count;
        }
        catch (Exception e) { Log.Erro("Falha nos equipamentos (MA): " + e.Message); return 0; }
    }

    public int CicloArtigos()
    {
        if (!cfg.GetBool("ImportarArtigos", false)) return 0;
        bool sim = cfg.Simular || cfg.GetBool("SimularArtigos", false);
        int enviados = 0;
        try
        {
            if (fs == null && !sim) fs = new Firestore(cfg);
            string fMarcaA = Path.Combine(cfg.Pasta, "estado_artigos.txt");
            string fCache = Path.Combine(cfg.Pasta, "estado_artigos_enviados.txt");
            DateTime? desde = null;
            if (File.Exists(fMarcaA)) desde = DateTime.ParseExact(File.ReadAllText(fMarcaA).Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture);
            DateTime inicio = DateTime.Today;
            Dictionary<string, string> cache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (File.Exists(fCache))
                foreach (string ln in File.ReadAllLines(fCache, Encoding.UTF8)) { int k = ln.IndexOf('\t'); if (k > 0) cache[ln.Substring(0, k)] = ln.Substring(k + 1); }
            List<string> refs = FonteArtigos.ArtigosAlterados(desde);
            int limite = cfg.GetInt("MaxEscritasPorDia", 15000);
            bool completo = true;
            for (int i = 0; i < refs.Count; i += 200)
            {
                List<ArtigoPHC> l = FonteArtigos.LerArtigos(refs.GetRange(i, Math.Min(200, refs.Count - i)));
                List<Documento> docs = new List<Documento>();
                List<ArtigoPHC> mudados = new List<ArtigoPHC>();
                foreach (ArtigoPHC a in l)
                {
                    string ass;
                    if (cache.TryGetValue(a.Ref, out ass) && ass == a.Assinatura()) continue;
                    mudados.Add(a);
                    Documento d = new Documento();
                    d.Id = IdArtigo(a.Ref);
                    d.Texto("ref", a.Ref); d.Texto("design", a.Design); d.Texto("unidade", a.Unidade); d.Texto("familia", a.Familia);
                    d.Bool("ativo", !a.Inativo);
                    d.Bool("comSerie", a.ComSerie);
                    d.Bool("servico", a.Servico);
                    d.Decimal("stock", a.Stock); d.Decimal("reservadoPHC", a.Reservado); d.Decimal("emGuiasPHC", a.EmGuias);
                    d.Lista("pesquisa", Regras.Tokens(a.Ref, a.Design));
                    d.Texto("origem", "phc");
                    docs.Add(d);
                    Documento p = new Documento();
                    p.Id = d.Id + "/privado/custo";
                    p.Decimal("custo", a.Custo);
                    p.Decimal("pvp", a.Pvp);   // preço de venda 1 (s/IVA): só o Master vê
                    docs.Add(p);
                }
                if (docs.Count == 0) continue;
                if (EscritasHoje() + docs.Count > limite) { Log.Info("Limite diario de escritas atingido; os artigos continuam amanha."); completo = false; break; }
                if (sim) Log.Info("SIMULACAO: enviaria " + mudados.Count + " artigos (ex.: " + mudados[0].Ref + " stock " + mudados[0].Stock + ", reservado " + mudados[0].Reservado + ", em guias " + mudados[0].EmGuias + ")");
                else
                {
                    fs.Gravar("artigos", docs); ContarEscritas(docs.Count);
                    foreach (ArtigoPHC a in mudados) cache[a.Ref] = a.Assinatura();
                    StringBuilder sb = new StringBuilder();
                    foreach (KeyValuePair<string, string> kv in cache) sb.Append(kv.Key).Append('\t').Append(kv.Value).Append("\r\n");
                    File.WriteAllText(fCache, sb.ToString(), Encoding.UTF8);
                }
                enviados += mudados.Count;
            }
            // a marca so avanca quando tudo foi enviado (o dia de hoje volta a ser visto no ciclo seguinte; a cache evita reenvios)
            if (!sim && completo) File.WriteAllText(fMarcaA, inicio.ToString("yyyy-MM-dd"));
            if (enviados > 0) Log.Info((sim ? "SIMULACAO: " : "") + enviados + " artigos " + (sim ? "seriam enviados." : "enviados (stock / reservas)."));
        }
        catch (Exception e)
        {
            Log.Erro("Falha na sincronizacao de artigos: " + e.GetType().Name + ": " + e.Message);
            ultimoErro = e.Message;
        }
        return enviados;
    }

    // ---- emails pedidos pela plataforma (ex.: relatorio ao cliente): emails/{id} com estado 'Pendente'
    // EmailsTeste=endereco -> em vez do cliente, envia tudo para esse endereco (fase de testes).
    public int CicloEmails()
    {
        if (!cfg.GetBool("EnviarEmails", false) || cfg.Simular) return 0;
        int n = 0;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            foreach (KeyValuePair<string, Dictionary<string, object>> e in fs.Consultar("emails", "estado", "Pendente", 20))
            {
                Dictionary<string, object> c = e.Value;
                string para = Firestore.Valor(c, "para"), assunto = Firestore.Valor(c, "assunto"), html = Firestore.Valor(c, "html"), texto = Firestore.Valor(c, "texto");
                string folhaId = Firestore.Valor(c, "folhaId");
                string teste = cfg.Get("EmailsTeste", "");
                string destino = teste != "" ? teste : para;
                if (teste != "") assunto = "[TESTE - seria para " + para + "] " + assunto;
                Documento d = new Documento();
                d.Id = e.Key;
                string estado = "Enviado", erro = "";
                try
                {
                    foreach (string d1 in para.Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries))
                        if (!Regex.IsMatch(d1.Trim(), @"^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$")) throw new Exception("endereco invalido: " + d1.Trim());
                    if (para.Trim() == "") throw new Exception("sem endereco");
                    Dictionary<string, byte[]> imgs = new Dictionary<string, byte[]>();
                    string ass = Firestore.Valor(c, "assinaturaPng");
                    int k = ass.IndexOf("base64,");
                    if (k > 0) imgs["assinatura"] = Convert.FromBase64String(ass.Substring(k + 7));
                    // logótipo: se existir logo-arpuro.png na pasta da ponte, vai embebido (cid) em vez do link para a internet
                    string logo = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "logo-arpuro.png");
                    Match ml = Regex.Match(html, "src=\"[^\"]*img/logo-arpuro\\.png\"");
                    if (ml.Success && File.Exists(logo)) { imgs["logoarpuro"] = File.ReadAllBytes(logo); html = html.Replace(ml.Value, "src=\"cid:logoarpuro\""); }
                    // anexos (só orçamentos: a proposta em PDF)
                    List<Tuple<string, string, byte[]>> anexos = new List<Tuple<string, string, byte[]>>();
                    object anx;
                    if (c.TryGetValue("anexos", out anx))
                    {
                        List<object> la = EscritaTeste.FS(anx) as List<object>;
                        if (la != null)
                            foreach (object o in la)
                            {
                                Dictionary<string, object> am = o as Dictionary<string, object>;
                                if (am == null || !am.ContainsKey("b64")) continue;
                                string nm = am.ContainsKey("nome") ? Convert.ToString(am["nome"]) : "anexo.pdf", tp = am.ContainsKey("tipo") ? Convert.ToString(am["tipo"]) : "application/pdf";
                                anexos.Add(Tuple.Create(Regex.Replace(nm, "[\\\\/:*?\"<>|]", "_"), tp, Convert.FromBase64String(Convert.ToString(am["b64"]))));
                            }
                    }
                    Correio.Enviar(cfg, destino, assunto, html, texto == "" ? null : texto, imgs, anexos);
                    Log.Info("Email enviado para " + destino + ": " + assunto);
                    n++;
                }
                catch (Exception ex) { estado = "Erro"; erro = ex.Message; Log.Erro("Email " + e.Key + " nao enviado: " + ex.Message); }
                d.Texto("estado", estado);
                d.Texto("erro", erro);
                d.Texto("enviadoPara", estado == "Enviado" ? destino : "");
                d.Data("enviadoEm", DateTime.Now);
                List<Documento> docs = new List<Documento> { d };
                fs.Gravar("emails", docs);
                string orcId = Firestore.Valor(c, "orcamentoId");
                if (Firestore.Valor(c, "tipo") == "orcamento" && orcId != "")
                {
                    // orçamento enviado ao cliente: estado do envio no próprio orçamento
                    Documento o = new Documento();
                    o.Id = orcId;
                    Documento m = new Documento();
                    m.Texto("para", para); m.Texto("estado", estado); m.Texto("erro", erro); m.Texto("emailId", e.Key); m.Data("em", DateTime.Now);
                    o.Mapa("envio", m);
                    fs.Gravar("orcamentos", new List<Documento> { o });
                    ContarEscritas(1);
                }
                else if (Firestore.Valor(c, "tipo") == "pedidoNE" && Firestore.Valor(c, "pedidoNE") != "")
                {
                    // pedido de nota de encomenda enviado ao cliente: estado do envio no próprio pedido
                    Documento o = new Documento();
                    o.Id = Firestore.Valor(c, "pedidoNE");
                    Documento m = new Documento();
                    m.Texto("para", para); m.Texto("estado", estado); m.Texto("erro", erro); m.Texto("emailId", e.Key); m.Data("em", DateTime.Now);
                    o.Mapa("envio", m);
                    fs.Gravar("pedidosNE", new List<Documento> { o });
                    ContarEscritas(1);
                }
                else if (folhaId != "")
                {
                    Documento f = new Documento();
                    f.Id = folhaId;
                    Documento m = new Documento();
                    m.Texto("para", para); m.Texto("estado", estado); m.Texto("erro", erro); m.Texto("emailId", e.Key); m.Data("em", DateTime.Now);
                    f.Mapa(Firestore.Valor(c, "tipo") == "agendamento" ? "avisoEnviado" : "relatorioEnviado", m);
                    fs.Gravar("folhas", new List<Documento> { f });
                }
                ContarEscritas(folhaId != "" ? 2 : 1);
            }
        }
        catch (Exception e) { Log.Erro("Falha nos emails: " + e.GetType().Name + ": " + e.Message); }
        return n;
    }

    // ---- avisos no telemovel (Firebase Cloud Messaging): avisos/{id} com estado 'Pendente'
    // {uids[], titulo, texto, link}; os telemoveis de cada utilizador estao em dispositivos/{id} {uid, token}.
    // EnviarAvisos=0 desliga. Telemovel que ja nao existe (FCM 404/UNREGISTERED) -> dispositivo apagado.
    public int CicloAvisos()
    {
        if (!cfg.GetBool("EnviarAvisos", true) || cfg.Simular) return 0;
        int n = 0;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            string fcm = cfg.Get("FcmServidor", "fcm.googleapis.com");
            foreach (KeyValuePair<string, Dictionary<string, object>> a in fs.Consultar("avisos", "estado", "Pendente", 20))
            {
                Dictionary<string, object> c = a.Value;
                string titulo = Firestore.Valor(c, "titulo"), texto = Firestore.Valor(c, "texto"), link = Firestore.Valor(c, "link");
                int ok = 0, falhas = 0;
                string erro = "";
                List<string> apagar = new List<string>();
                List<string> uids = Firestore.Textos(c, "uids");
                foreach (string uid in uids)
                {
                    if (uid == "") continue;
                    foreach (KeyValuePair<string, Dictionary<string, object>> disp in fs.Consultar("dispositivos", "uid", uid, 10))
                    {
                        string token = Firestore.Valor(disp.Value, "token");
                        if (token == "") continue;
                        string corpo = "{\"message\":{\"token\":" + Json.Texto(token) +
                            ",\"webpush\":{\"notification\":{\"title\":" + Json.Texto(titulo) + ",\"body\":" + Json.Texto(texto) +
                            ",\"icon\":\"https://redemovel.github.io/Climatizacao/img/icone-192.png\",\"tag\":" + Json.Texto(Firestore.Valor(c, "folhaId")) + ",\"renotify\":true}" +
                            (link != "" ? ",\"fcm_options\":{\"link\":" + Json.Texto(link) + "}" : "") + "}}}";
                        try
                        {
                            Resposta r = Https.Pedir(cfg, fcm, "POST", "/v1/projects/" + fs.Projeto + "/messages:send", "application/json; charset=utf-8", corpo, fs.TokenAcesso());
                            if (r.Estado == 200) ok++;
                            else if (r.Estado == 404 || (r.Corpo ?? "").Contains("UNREGISTERED")) apagar.Add(disp.Key);
                            else { falhas++; erro = "HTTP " + r.Estado + ": " + ContaServico.Resumir(r.Corpo); }
                        }
                        catch (Exception ex) { falhas++; erro = ex.Message; }
                    }
                }
                if (erro != "") Log.Erro("Aviso " + a.Key + ": " + erro);
                Documento d = new Documento();
                d.Id = a.Key;
                d.Texto("estado", falhas > 0 && ok == 0 ? "Erro" : "Enviado");
                d.Texto("erro", erro);
                d.Inteiro("enviados", ok);
                d.Data("enviadoEm", DateTime.Now);
                fs.Gravar("avisos", new List<Documento> { d });
                if (apagar.Count > 0) { fs.Apagar("dispositivos", apagar); Log.Info(apagar.Count + " telemovel(eis) sem registo retirado(s)."); }
                ContarEscritas(1 + apagar.Count);
                if (ok > 0) Log.Info("Aviso enviado para " + ok + " telemovel(eis): " + titulo);
                n += ok;
            }
        }
        catch (Exception e) { Log.Erro("Falha nos avisos: " + e.GetType().Name + ": " + e.Message); }
        return n;
    }

    public List<KeyValuePair<string, Dictionary<string, object>>> Emails(string estado)
    {
        if (fs == null) fs = new Firestore(cfg);
        return fs.Consultar("emails", "estado", estado, 20);
    }

    // pedido: sincronização pedida na plataforma (↻ PHC) — também atualiza já os fornecedores
    public void CicloCompleto(bool pedido = false)
    {
        Ciclo();
        CicloFolhas();
        CicloArtigos();
        CicloEquipamentos();
        CicloFornecedores(pedido);
        CicloEmails();
        CicloAvisos();
        CicloPropostas();
        CicloPedidosNE();
        CicloEscritaTeste(false);
        CicloValidarNE();
        CicloDuracoes(false);
        CicloFechadas();
    }

    // Fase 5 (EscreverTeste=1): folhas criadas/alteradas na plataforma -> FO 114 na base TESTE, a cada EscreverTesteSegundos.
    DateTime proxEscritaTeste = DateTime.MinValue;
    EscritaTeste escritaTeste;
    public int CicloEscritaTeste(bool jaUmaVez)
    {
        bool prod = cfg.Get("EscreverProducao", "0") == "1";
        if (!jaUmaVez && !prod && !cfg.GetBool("EscreverTeste", false)) return 0;
        if (!jaUmaVez && DateTime.Now < proxEscritaTeste) return 0;
        proxEscritaTeste = DateTime.Now.AddSeconds(cfg.GetInt(prod ? "EscreverProducaoSegundos" : "EscreverTesteSegundos", 60));
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            // produção (depois do corte com a NetWorker) ou base de testes — nunca as duas
            if (escritaTeste == null || escritaTeste.Producao != prod) escritaTeste = new EscritaTeste(cfg, prod);
            int g = escritaTeste.CicloGuiasTeste(fs);   // primeiro as guias: as folhas ligam-se às linhas delas
            int r = escritaTeste.CicloRegistosTeste(fs);
            if (g > 0) aguardaCodigoAT = true;
            int c = escritaTeste.CicloCodigosAT(fs);
            if (prod) aguardaCodigoAT = escritaTeste.AguardamCodigo > 0;
            return g + r + c + escritaTeste.CicloFolhasTeste(fs);
        }
        catch (Exception e) { Log.Erro("Escrita " + (prod ? "PRODUCAO" : "TESTE") + ": " + e.Message); return 0; }
    }

    // ================= Indicadores (dashboard): calculados uma vez por dia (HoraIndicadores, 3h por omissão) =================
    // estatisticas/{AAAA-MM}: equipa no mês (staff) · estatisticas/{AAAA-MM}/tecnicos/{uid}: cada técnico (o próprio)
    // estatisticas/atual: trabalho por faturar, folhas paradas, agenda (staff) · estatisticas/atual/privado/valores (Master)
    public bool HoraDosIndicadores()
    {
        DateTime agora = DateTime.Now;
        if (agora.Hour < cfg.GetInt("HoraIndicadores", 3)) return false;
        string f = Path.Combine(cfg.Pasta, "estado_indicadores.txt");
        string ultimo = File.Exists(f) ? File.ReadAllText(f).Trim() : "";
        return ultimo != agora.ToString("yyyy-MM-dd");
    }
    class Pessoa
    {
        public string Nome = "", Uid = "";
        public decimal Horas, HorasReais, HorasPrevistas, FechosHoras;
        public HashSet<string> Dias = new HashSet<string>();
        public int DiasPessoa = -1;   // totais: soma dos dias de cada pessoa (para a média por pessoa e dia)
        public int Previstas, Concluidas, ComPrevista, ComRelatorio, ComAssinatura, Guias, GuiasNoDia, GuiasPorGastar, Fechos, FechosJustificados;
        public void Escrever(Documento d)
        {
            d.Texto("nome", Nome); d.Texto("uid", Uid);
            d.Decimal("horas", Math.Round(Horas, 2)); d.Inteiro("dias", DiasPessoa >= 0 ? DiasPessoa : Dias.Count);
            d.Inteiro("previstas", Previstas); d.Inteiro("concluidas", Concluidas); d.Inteiro("comPrevista", ComPrevista);
            d.Decimal("horasReais", Math.Round(HorasReais, 2)); d.Decimal("horasPrevistas", Math.Round(HorasPrevistas, 2));
            d.Inteiro("comRelatorio", ComRelatorio); d.Inteiro("comAssinatura", ComAssinatura);
            d.Inteiro("guias", Guias); d.Inteiro("guiasNoDia", GuiasNoDia); d.Inteiro("guiasPorGastar", GuiasPorGastar);
            d.Inteiro("fechos", Fechos); d.Inteiro("fechosJustificados", FechosJustificados); d.Decimal("fechosHoras", Math.Round(FechosHoras, 2));
        }
    }
    static decimal NumE(Dictionary<string, object> m, string k) { object v; return m != null && m.TryGetValue(k, out v) && v is decimal ? (decimal)v : 0m; }
    static string TxtE(Dictionary<string, object> m, string k) { object v; return m != null && m.TryGetValue(k, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : ""; }
    static DateTime? DataE(Dictionary<string, object> m, string k) { object v; return m != null && m.TryGetValue(k, out v) && v is DateTime ? (DateTime?)(DateTime)v : null; }
    static List<object> ListaE(Dictionary<string, object> m, string k) { object v; return m != null && m.TryGetValue(k, out v) ? v as List<object> ?? new List<object>() : new List<object>(); }
    static Dictionary<string, object> Plano(Dictionary<string, object> raw)
    {
        Dictionary<string, object> r = new Dictionary<string, object>();
        foreach (KeyValuePair<string, object> kv in raw) r[kv.Key] = EscritaTeste.FS(kv.Value);
        return r;
    }
    // Ultima mudança para um estado (historico[].estado/em)
    static DateTime? QuandoEstado(Dictionary<string, object> f, string estado)
    {
        DateTime? q = null;
        foreach (object o in ListaE(f, "historico"))
        {
            Dictionary<string, object> h = o as Dictionary<string, object>;
            if (TxtE(h, "estado") == estado) { DateTime? e = DataE(h, "em"); if (e.HasValue) q = e; }
        }
        return q;
    }

    public List<string> CicloIndicadores(int meses)
    {
        List<string> o = new List<string>();
        if (fs == null) fs = new Firestore(cfg);
        DateTime hoje = DateTime.Today;
        DateTime inicio = new DateTime(hoje.Year, hoje.Month, 1).AddMonths(-(Math.Max(1, meses) - 1));
        // colaboradores (equipa dos tempos) -> uid
        Dictionary<string, Pessoa> modelo = new Dictionary<string, Pessoa>();
        Dictionary<string, string> chavePorUid = new Dictionary<string, string>();
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarSel("colaboradores", null, new[] { "nome", "uid", "ativo" }, 500))
        {
            Dictionary<string, object> c = Plano(kv.Value);
            Pessoa p = new Pessoa { Nome = TxtE(c, "nome"), Uid = TxtE(c, "uid") };
            modelo[kv.Key] = p;
            if (p.Uid != "") chavePorUid[p.Uid] = kv.Key;
        }
        Dictionary<string, Dictionary<string, Pessoa>> porMes = new Dictionary<string, Dictionary<string, Pessoa>>();
        Func<DateTime, string, string, Pessoa> pessoa = (quando, chave, nome) =>
        {
            string mes = quando.ToString("yyyy-MM");
            Dictionary<string, Pessoa> m;
            if (!porMes.TryGetValue(mes, out m)) { m = new Dictionary<string, Pessoa>(); porMes[mes] = m; }
            Pessoa p;
            if (!m.TryGetValue(chave, out p))
            {
                Pessoa b; modelo.TryGetValue(chave, out b);
                p = new Pessoa { Nome = b != null ? b.Nome : nome, Uid = b != null ? b.Uid : (chave.StartsWith("uid:") ? chave.Substring(4) : "") };
                m[chave] = p;
            }
            if (p.Nome == "" && nome != "") p.Nome = nome;
            return p;
        };
        Func<string, string> chaveUid = uid => chavePorUid.ContainsKey(uid) ? chavePorUid[uid] : "uid:" + uid;
        for (DateTime m = inicio; m <= hoje; m = m.AddMonths(1)) if (!porMes.ContainsKey(m.ToString("yyyy-MM"))) porMes[m.ToString("yyyy-MM")] = new Dictionary<string, Pessoa>();

        // ---- folhas alteradas desde o início do período (tempos e conclusões desses meses)
        List<KeyValuePair<string, Dictionary<string, object>>> folhas = fs.ConsultarSel("folhas", Firestore.FiltroDataDesde("atualizadoEm", inicio),
            new[] { "numero", "estado", "tecnicoUid", "tecnicoNome", "duracaoPrevista", "tempos", "historico", "relatorio", "assinatura.em", "assinatura.ausente" }, 10000);
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in folhas)
        {
            Dictionary<string, object> f = Plano(kv.Value);
            decimal real = 0;
            foreach (object ot in ListaE(f, "tempos"))
            {
                Dictionary<string, object> t = ot as Dictionary<string, object>;
                DateTime? dt = DataE(t, "data");
                decimal h = NumE(t, "horas");
                real += h;
                if (!dt.HasValue || dt.Value < inicio || h <= 0) continue;
                List<object> eq = ListaE(t, "equipa");
                if (eq.Count == 0) { string u = TxtE(t, "uid"); if (u != "") { Pessoa p = pessoa(dt.Value, chaveUid(u), ""); p.Horas += h; p.Dias.Add(dt.Value.ToString("yyyy-MM-dd")); } continue; }
                foreach (object oe in eq)
                {
                    Dictionary<string, object> e = oe as Dictionary<string, object>;
                    string id = TxtE(e, "id");
                    if (id == "") continue;
                    Pessoa p = pessoa(dt.Value, id, TxtE(e, "nome"));
                    p.Horas += h; p.Dias.Add(dt.Value.ToString("yyyy-MM-dd"));
                }
            }
            DateTime? conc = QuandoEstado(f, "Concluída");
            string tec = TxtE(f, "tecnicoUid");
            if (conc.HasValue && conc.Value >= inicio && tec != "")
            {
                Pessoa p = pessoa(conc.Value, chaveUid(tec), TxtE(f, "tecnicoNome"));
                p.Concluidas++;
                decimal prev = NumE(f, "duracaoPrevista");
                if (prev > 0 && real > 0) { p.ComPrevista++; p.HorasReais += real; p.HorasPrevistas += prev; }
                if (TxtE(f, "relatorio").Trim() != "") p.ComRelatorio++;
                object ass; if (f.TryGetValue("assinatura", out ass) && ass is Dictionary<string, object> && ((Dictionary<string, object>)ass).ContainsKey("em") && TxtE((Dictionary<string, object>)ass, "ausente") != "True") p.ComAssinatura++;
            }
        }
        o.Add(folhas.Count + " folhas lidas.");

        // ---- folhas previstas para cada mês (data prevista), para comparar com as concluídas
        List<KeyValuePair<string, Dictionary<string, object>>> agendadas = fs.ConsultarSel("folhas", Firestore.FiltroDataDesde("dataPrevista", inicio),
            new[] { "dataPrevista", "estado", "tecnicoUid", "tecnicoNome" }, 10000);
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in agendadas)
        {
            Dictionary<string, object> f = Plano(kv.Value);
            DateTime? dp = DataE(f, "dataPrevista");
            string tec = TxtE(f, "tecnicoUid");
            if (!dp.HasValue || dp.Value.Date >= new DateTime(hoje.Year, hoje.Month, 1).AddMonths(1) || TxtE(f, "estado") == "Anulada" || tec == "") continue;
            pessoa(dp.Value, chaveUid(tec), TxtE(f, "tecnicoNome")).Previstas++;
        }
        o.Add(agendadas.Count + " folhas com data prevista lidas.");

        // ---- guias que saíram no período
        List<KeyValuePair<string, Dictionary<string, object>>> guias = fs.ConsultarSel("guias", Firestore.FiltroDataDesde("dataSaida", inicio),
            new[] { "tecnicoUid", "tecnicoNome", "estado", "dataSaida", "linhas", "historico" }, 5000);
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in guias)
        {
            Dictionary<string, object> g = Plano(kv.Value);
            DateTime? saida = DataE(g, "dataSaida");
            string est = TxtE(g, "estado"), tec = TxtE(g, "tecnicoUid");
            if (!saida.HasValue || tec == "" || est == "Anulada" || est == "Por comunicar") continue;
            Pessoa p = pessoa(saida.Value, chaveUid(tec), TxtE(g, "tecnicoNome"));
            p.Guias++;
            DateTime? fech = QuandoEstado(g, "Fechada");
            if (fech.HasValue && fech.Value.Date <= saida.Value.Date.AddDays(1)) p.GuiasNoDia++;
            if (est == "Comunicada" && saida.Value.Date < hoje)
                foreach (object ol in ListaE(g, "linhas"))
                {
                    Dictionary<string, object> l = ol as Dictionary<string, object>;
                    if (NumE(l, "qtd") - NumE(l, "consumido") - NumE(l, "devolvido") > 0.0005m) { p.GuiasPorGastar++; break; }
                }
        }
        o.Add(guias.Count + " guias lidas.");

        // ---- fechos do dia
        List<KeyValuePair<string, Dictionary<string, object>>> fechos = fs.ConsultarSel("fechos", Firestore.FiltroDataDesde("criadoEm", inicio),
            new[] { "uid", "nome", "dia", "horas", "justificacao" }, 5000);
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in fechos)
        {
            Dictionary<string, object> fc = Plano(kv.Value);
            DateTime dia;
            if (!DateTime.TryParseExact(TxtE(fc, "dia"), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out dia) || dia < inicio) continue;
            string u = TxtE(fc, "uid"); if (u == "") continue;
            Pessoa p = pessoa(dia, chaveUid(u), TxtE(fc, "nome"));
            p.Fechos++; p.FechosHoras += NumE(fc, "horas");
            if (TxtE(fc, "justificacao").Trim() != "") p.FechosJustificados++;
        }
        o.Add(fechos.Count + " fechos lidos.");

        // ---- gravar por mês
        foreach (KeyValuePair<string, Dictionary<string, Pessoa>> mes in porMes)
        {
            Documento d = new Documento { Id = mes.Key };
            d.Texto("mes", mes.Key); d.Data("geradoEm", DateTime.Now);
            Documento pes = new Documento();
            Pessoa tot = new Pessoa { Nome = "Total", DiasPessoa = 0 };
            List<Documento> tecs = new List<Documento>();
            foreach (KeyValuePair<string, Pessoa> kv in mes.Value)
            {
                Pessoa p = kv.Value;
                if (p.Horas == 0 && p.Previstas == 0 && p.Concluidas == 0 && p.Guias == 0 && p.Fechos == 0) continue;
                Documento x = new Documento(); p.Escrever(x);
                pes.Mapa(Regex.Replace(kv.Key, @"[^A-Za-z0-9_]", "_"), x);
                tot.Horas += p.Horas; tot.Previstas += p.Previstas; tot.Concluidas += p.Concluidas; tot.ComPrevista += p.ComPrevista; tot.HorasReais += p.HorasReais; tot.HorasPrevistas += p.HorasPrevistas;
                tot.ComRelatorio += p.ComRelatorio; tot.ComAssinatura += p.ComAssinatura; tot.Guias += p.Guias; tot.GuiasNoDia += p.GuiasNoDia; tot.GuiasPorGastar += p.GuiasPorGastar;
                tot.Fechos += p.Fechos; tot.FechosJustificados += p.FechosJustificados; tot.FechosHoras += p.FechosHoras;
                tot.DiasPessoa += p.Dias.Count;
                if (p.Uid != "") { Documento t = new Documento { Id = p.Uid }; p.Escrever(t); t.Texto("mes", mes.Key); t.Data("geradoEm", DateTime.Now); tecs.Add(t); }
            }
            d.Mapa("pessoas", pes);
            Documento td = new Documento(); tot.Escrever(td); d.Mapa("totais", td);
            fs.Gravar("estatisticas", new List<Documento> { d });
            if (tecs.Count > 0) fs.Gravar("estatisticas/" + mes.Key + "/tecnicos", tecs);
        }
        o.Add(porMes.Count + " mes(es) gravados.");

        // ---- situação atual: por faturar, paradas, agenda
        DateTime agora = DateTime.Now;
        string[] camposA = new[] { "numero", "clienteNome", "estado", "tecnicoNome", "estadoAlteradoEm", "historico", "pendencia", "dataPrevista", "origem" };
        Documento at = new Documento { Id = "atual" };
        at.Data("geradoEm", agora);
        List<Dictionary<string, object>> porFat = new List<Dictionary<string, object>>();
        Documento porEst = new Documento();
        foreach (string est in new[] { "Concluída", "Revista", "Aguarda NE" })
        {
            List<KeyValuePair<string, Dictionary<string, object>>> l = fs.ConsultarSel("folhas", Firestore.FiltroIgual("estado", est), camposA, 5000);
            porEst.Inteiro(est.Replace("í", "i").Replace(" ", ""), l.Count);
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in l) { Dictionary<string, object> f = Plano(kv.Value); f["_id"] = kv.Key; porFat.Add(f); }
        }
        Func<Dictionary<string, object>, int> dias = f =>
        {
            DateTime? e = DataE(f, "estadoAlteradoEm") ?? QuandoEstado(f, TxtE(f, "estado"));
            return e.HasValue ? Math.Max(0, (int)(agora - e.Value).TotalDays) : 0;
        };
        porFat.Sort((a, b) => dias(b).CompareTo(dias(a)));
        at.Inteiro("porFaturar", porFat.Count);
        at.Mapa("porFaturarEstados", porEst);
        int soma = 0, mais30 = 0; foreach (Dictionary<string, object> f in porFat) { int dd = dias(f); soma += dd; if (dd > 30) mais30++; }
        at.Inteiro("porFaturarDiasMedio", porFat.Count > 0 ? soma / porFat.Count : 0);
        at.Inteiro("porFaturarMais30", mais30);
        List<Documento> lf = new List<Documento>();
        foreach (Dictionary<string, object> f in porFat.GetRange(0, Math.Min(40, porFat.Count)))
        {
            Documento x = new Documento();
            x.Texto("id", TxtE(f, "_id")); x.Texto("numero", TxtE(f, "numero")); x.Texto("cliente", TxtE(f, "clienteNome"));
            x.Texto("estado", TxtE(f, "estado")); x.Texto("tecnico", TxtE(f, "tecnicoNome")); x.Inteiro("dias", dias(f));
            lf.Add(x);
        }
        at.ListaMapas("porFaturarLista", lf);
        // paradas: Pendente por motivo
        List<KeyValuePair<string, Dictionary<string, object>>> pend = fs.ConsultarSel("folhas", Firestore.FiltroIgual("estado", "Pendente"), camposA, 3000);
        Dictionary<string, int> motivos = new Dictionary<string, int>();
        List<Dictionary<string, object>> pl = new List<Dictionary<string, object>>();
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in pend)
        {
            Dictionary<string, object> f = Plano(kv.Value); f["_id"] = kv.Key; pl.Add(f);
            object pe; string mot = f.TryGetValue("pendencia", out pe) ? TxtE(pe as Dictionary<string, object>, "motivo") : "";
            if (mot == "") mot = "Outro";
            motivos[mot] = (motivos.ContainsKey(mot) ? motivos[mot] : 0) + 1;
        }
        pl.Sort((a, b) => dias(b).CompareTo(dias(a)));
        at.Inteiro("pendentes", pend.Count);
        List<Documento> pm = new List<Documento>();
        foreach (KeyValuePair<string, int> kv in motivos) { Documento x = new Documento(); x.Texto("motivo", kv.Key); x.Inteiro("n", kv.Value); pm.Add(x); }
        at.ListaMapas("pendentesMotivos", pm);
        List<Documento> lp = new List<Documento>();
        foreach (Dictionary<string, object> f in pl.GetRange(0, Math.Min(20, pl.Count)))
        {
            Documento x = new Documento();
            object pe; string mot = f.TryGetValue("pendencia", out pe) ? TxtE(pe as Dictionary<string, object>, "motivo") : "";
            x.Texto("id", TxtE(f, "_id")); x.Texto("numero", TxtE(f, "numero")); x.Texto("cliente", TxtE(f, "clienteNome"));
            x.Texto("motivo", mot); x.Texto("tecnico", TxtE(f, "tecnicoNome")); x.Inteiro("dias", dias(f));
            lp.Add(x);
        }
        at.ListaMapas("pendentesLista", lp);
        // agenda: por agendar e agendadas em atraso
        at.Inteiro("porAgendar", fs.ConsultarSel("folhas", Firestore.FiltroIgual("estado", "Por agendar"), new[] { "estado" }, 3000).Count);
        int atraso = 0;
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarSel("folhas", Firestore.FiltroIgual("estado", "Agendada"), new[] { "dataPrevista" }, 3000))
        { DateTime? dp = DataE(Plano(kv.Value), "dataPrevista"); if (dp.HasValue && dp.Value.Date < hoje) atraso++; }
        at.Inteiro("emAtraso", atraso);
        fs.Gravar("estatisticas", new List<Documento> { at });
        // valores (Master): total de venda do PHC das folhas por faturar
        decimal total = 0; Documento vEst = new Documento(); Documento vFol = new Documento();
        Dictionary<string, decimal> porE = new Dictionary<string, decimal>();
        List<string> ids = new List<string>();
        foreach (Dictionary<string, object> f in porFat) ids.Add(TxtE(f, "_id") + "/privado/phc");
        for (int i = 0; i < ids.Count; i += 100)
        {
            Dictionary<string, Dictionary<string, object>> pv = fs.LerVarios("folhas", ids.GetRange(i, Math.Min(100, ids.Count - i)), true);
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in pv)
            {
                decimal v; decimal.TryParse(Firestore.Valor(kv.Value, "totalVenda"), NumberStyles.Any, CultureInfo.InvariantCulture, out v);
                string fid = kv.Key.Split('/')[0];
                total += v;
                Dictionary<string, object> f = porFat.Find(x => TxtE(x, "_id") == fid);
                string est = f != null ? TxtE(f, "estado").Replace("í", "i").Replace(" ", "") : "";
                porE[est] = (porE.ContainsKey(est) ? porE[est] : 0) + v;
                if (f != null && porFat.IndexOf(f) < 40) vFol.Decimal(Regex.Replace(fid, @"[^A-Za-z0-9_]", "_"), v);
            }
        }
        foreach (KeyValuePair<string, decimal> kv in porE) vEst.Decimal(kv.Key, kv.Value);
        Documento pvd = new Documento { Id = "atual/privado/valores" };
        pvd.Decimal("porFaturarValor", total); pvd.Mapa("porEstado", vEst); pvd.Mapa("folhas", vFol); pvd.Data("geradoEm", agora);
        fs.Gravar("estatisticas", new List<Documento> { pvd });
        o.Add("Situacao atual: " + porFat.Count + " por faturar, " + pend.Count + " pendentes.");
        File.WriteAllText(Path.Combine(cfg.Pasta, "estado_indicadores.txt"), hoje.ToString("yyyy-MM-dd"));
        Log.Info("Indicadores: " + string.Join(" ", o.ToArray()));
        return o;
    }

    // Horário de trabalho (2.a a 6.a, HorarioInicio–HorarioFim): campainha mais frequente
    public int CampainhaSegundos { get { return Math.Max(5, cfg.GetInt("CampainhaSegundos", 15)); } }
    public int CampainhaForaSegundos { get { return Math.Max(15, cfg.GetInt("CampainhaForaSegundos", 300)); } }
    public bool EmHorario(DateTime t)
    {
        if (t.DayOfWeek == DayOfWeek.Saturday || t.DayOfWeek == DayOfWeek.Sunday) return false;
        return t.Hour >= cfg.GetInt("HorarioInicio", 8) && t.Hour < cfg.GetInt("HorarioFim", 20);
    }

    // /reservas [REF|TODAS] [acertar]: recalcula o material reservado na plataforma (resFolhas: folhas não faturadas/anuladas;
    // resGuias: o que falta aplicar ou devolver nas guias abertas) e compara com o que está nos artigos; «acertar» corrige.
    public List<string> Reservas(string alvo, bool acertar)
    {
        List<string> o = new List<string>();
        if (fs == null) fs = new Firestore(cfg);
        bool todas = alvo.ToUpperInvariant() == "TODAS";
        string idAlvo = todas ? "" : IdArtigo(alvo);
        Dictionary<string, decimal> resF = new Dictionary<string, decimal>(), resG = new Dictionary<string, decimal>();
        List<string> det = new List<string>();
        int nf = 0, ng = 0;
        foreach (string est in new[] { "Por agendar", "Agendada", "Em curso", "Pendente", "Concluída", "Revista", "Aguarda NE" })
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.Consultar("folhas", "estado", est, 3000))
            {
                nf++;
                object mo; if (!kv.Value.TryGetValue("materiais", out mo)) continue;
                List<object> ms = EscritaTeste.FS(mo) as List<object>;
                if (ms == null) continue;
                foreach (object x in ms)
                {
                    Dictionary<string, object> mm = x as Dictionary<string, object>;
                    string art = mm != null && mm.ContainsKey("artigoId") ? Convert.ToString(mm["artigoId"]) : "";
                    if (art == "") continue;
                    decimal q = mm.ContainsKey("qtd") ? Convert.ToDecimal(mm["qtd"], CultureInfo.InvariantCulture) : 0;
                    resF[art] = (resF.ContainsKey(art) ? resF[art] : 0) + q;
                    if (art == idAlvo) det.Add("  folha " + Firestore.Valor(kv.Value, "numero") + " · " + Firestore.Valor(kv.Value, "clienteNome") + " · " + est + " · " + q.ToString("0.###", CultureInfo.InvariantCulture));
                }
            }
        foreach (string est in new[] { "Por comunicar", "Comunicada" })
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.Consultar("guias", "estado", est, 2000))
            {
                ng++;
                object lo; if (!kv.Value.TryGetValue("linhas", out lo)) continue;
                List<object> ls = EscritaTeste.FS(lo) as List<object>;
                if (ls == null) continue;
                foreach (object x in ls)
                {
                    Dictionary<string, object> l = x as Dictionary<string, object>;
                    string art = l != null && l.ContainsKey("artigoId") ? Convert.ToString(l["artigoId"]) : "";
                    if (art == "") continue;
                    Func<string, decimal> n = k => l.ContainsKey(k) && l[k] != null ? Convert.ToDecimal(l[k], CultureInfo.InvariantCulture) : 0;
                    decimal saldo = n("qtd") - n("consumido") - n("devolvido");
                    if (saldo <= 0) continue;
                    resG[art] = (resG.ContainsKey(art) ? resG[art] : 0) + saldo;
                    if (art == idAlvo) det.Add("  guia " + (Firestore.Valor(kv.Value, "numero") != "" ? Firestore.Valor(kv.Value, "numero") : kv.Key) + " · " + Firestore.Valor(kv.Value, "clienteNome") + " · " + est + " · por aplicar/devolver " + saldo.ToString("0.###", CultureInfo.InvariantCulture));
                }
            }
        o.Add("Plataforma: " + nf + " folhas abertas e " + ng + " guias abertas lidas.");
        // artigos a comparar
        List<string> ids = new List<string>();
        if (todas) { foreach (string k in resF.Keys) ids.Add(k); foreach (string k in resG.Keys) if (!ids.Contains(k)) ids.Add(k);
                     foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarNaoZero("artigos", "resFolhas", 5000)) if (!ids.Contains(kv.Key)) ids.Add(kv.Key);
                     foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarNaoZero("artigos", "resGuias", 5000)) if (!ids.Contains(kv.Key)) ids.Add(kv.Key); }
        else ids.Add(idAlvo);
        List<Documento> corr = new List<Documento>();
        for (int i = 0; i < ids.Count; i += 100)
        {
            List<string> parte = ids.GetRange(i, Math.Min(100, ids.Count - i));
            Dictionary<string, Dictionary<string, object>> arts = fs.LerVarios("artigos", parte);
            foreach (string id in parte)
            {
                Dictionary<string, object> a;
                if (!arts.TryGetValue(id, out a)) { if (!todas) o.Add("Artigo " + id + " nao existe na plataforma."); continue; }
                Func<string, decimal> v = k => { decimal d; return decimal.TryParse(Firestore.Valor(a, k), NumberStyles.Any, CultureInfo.InvariantCulture, out d) ? d : 0; };
                decimal f = resF.ContainsKey(id) ? resF[id] : 0, g = resG.ContainsKey(id) ? resG[id] : 0;
                bool dif = Math.Abs(v("resFolhas") - f) > 0.0005m || Math.Abs(v("resGuias") - g) > 0.0005m;
                if (!todas)
                {
                    o.Add("Artigo " + Firestore.Valor(a, "ref") + " (" + id + "): stock " + v("stock").ToString("0.###", CultureInfo.InvariantCulture) +
                          " · reservado PHC " + v("reservadoPHC").ToString("0.###", CultureInfo.InvariantCulture) + " · em guias PHC " + v("emGuiasPHC").ToString("0.###", CultureInfo.InvariantCulture));
                    o.Add("  plataforma: em folhas " + v("resFolhas").ToString("0.###", CultureInfo.InvariantCulture) + " (devia ser " + f.ToString("0.###", CultureInfo.InvariantCulture) + ")" +
                          " · em guias " + v("resGuias").ToString("0.###", CultureInfo.InvariantCulture) + " (devia ser " + g.ToString("0.###", CultureInfo.InvariantCulture) + ")");
                    o.Add("  disponivel = " + (v("stock") - v("reservadoPHC") - v("emGuiasPHC") - v("resFolhas") - v("resGuias")).ToString("0.###", CultureInfo.InvariantCulture) +
                          (dif ? " · depois de acertar: " + (v("stock") - v("reservadoPHC") - v("emGuiasPHC") - f - g).ToString("0.###", CultureInfo.InvariantCulture) : ""));
                    o.AddRange(det);
                }
                else if (dif) o.Add("  " + Firestore.Valor(a, "ref") + ": folhas " + v("resFolhas").ToString("0.###", CultureInfo.InvariantCulture) + " -> " + f.ToString("0.###", CultureInfo.InvariantCulture) +
                                    " · guias " + v("resGuias").ToString("0.###", CultureInfo.InvariantCulture) + " -> " + g.ToString("0.###", CultureInfo.InvariantCulture));
                if (dif) { Documento d = new Documento { Id = id }; d.Decimal("resFolhas", f); d.Decimal("resGuias", g); corr.Add(d); }
            }
        }
        o.Add(corr.Count + " artigo(s) com reservas da plataforma diferentes do que as folhas e guias abertas somam.");
        if (acertar && corr.Count > 0)
        {
            for (int i = 0; i < corr.Count; i += 100) fs.Gravar("artigos", corr.GetRange(i, Math.Min(100, corr.Count - i)));
            o.Add("Acertado.");
            Log.Info("Reservas da plataforma acertadas em " + corr.Count + " artigo(s).");
        }
        else if (corr.Count > 0) o.Add("Nada foi alterado. Para corrigir: PontePHC.exe /reservas " + (todas ? "TODAS" : "\"" + alvo + "\"") + " acertar");
        return o;
    }

    // Campainha: controlo/campainha {em, por}. Devolve true quando mudou desde a última leitura (e na primeira).
    // Se a leitura falhar, faz como antes (de 30 em 30 s).
    string campainhaVista = null;
    DateTime proxSemCampainha = DateTime.MinValue;
    public bool TocouCampainha()
    {
        if (cfg.Simular) return false;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            Dictionary<string, Dictionary<string, object>> r = fs.LerVarios("controlo", new List<string> { "campainha" });
            Dictionary<string, object> c;
            string v = r.TryGetValue("campainha", out c) ? Firestore.Valor(c, "em") + "|" + Firestore.Valor(c, "por") : "";
            if (v == campainhaVista) return false;
            campainhaVista = v;
            return true;
        }
        catch (Exception e)
        {
            if (DateTime.Now < proxSemCampainha) return false;
            proxSemCampainha = DateTime.Now.AddSeconds(30);
            Log.Erro("Campainha: " + e.Message);
            return true;
        }
    }

    // Guias e compras novas da plataforma -> PHC sem esperar pelo ciclo completo (só na produção).
    // Depois de gravar uma guia, o código AT passa a ser procurado de 10 em 10 s (CicloCodigosRapido).
    bool aguardaCodigoAT = true;
    public int CicloGuiasRapido()
    {
        if (cfg.Get("EscreverProducao", "0") != "1") return 0;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            if (escritaTeste == null || !escritaTeste.Producao) escritaTeste = new EscritaTeste(cfg, true);
            int g = escritaTeste.CicloGuiasTeste(fs);
            if (g > 0) aguardaCodigoAT = true;
            return g + escritaTeste.CicloRegistosTeste(fs);
        }
        catch (Exception e) { Log.Erro("Escrita PRODUCAO (guias/compras): " + e.Message); return 0; }
    }
    public int CicloCodigosRapido()
    {
        if (!aguardaCodigoAT || cfg.Get("EscreverProducao", "0") != "1") return 0;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            if (escritaTeste == null || !escritaTeste.Producao) escritaTeste = new EscritaTeste(cfg, true);
            int c = escritaTeste.CicloCodigosAT(fs);
            aguardaCodigoAT = escritaTeste.AguardamCodigo > 0;
            return c;
        }
        catch (Exception e) { Log.Erro("Codigos AT: " + e.Message); return 0; }
    }

    // ---- respostas dos clientes às propostas (página pública): passa a resposta para o orçamento e avisa por email
    // ---- Travão dos pedidos de NE (pedidosNE estado «A validar», criados pelo Master na plataforma):
    // 1) grava já no PHC as alterações pendentes da plataforma; 2) volta a ler cada FO do PHC; 3) só se as linhas e o total forem iguais
    // aos da pré-visualização é que o email segue (emails/ne-<código>) e o pedido passa a «Enviado»; senão «Recusado» com o motivo.
    // Em qualquer caso os valores do PHC são regravados em folhas/{id}/privado/phc, para a próxima pré-visualização já estar certa.
    static string Txt(object o) { return o == null ? "" : Convert.ToString(o, CultureInfo.InvariantCulture).Trim(); }
    static decimal Dec(object o) { if (o is decimal) return (decimal)o; decimal d; return decimal.TryParse(Txt(o), NumberStyles.Any, CultureInfo.InvariantCulture, out d) ? d : 0m; }
    public int CicloValidarNE()
    {
        if (cfg.Simular) return 0;
        int n = 0;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            List<KeyValuePair<string, Dictionary<string, object>>> l = fs.Consultar("pedidosNE", "estado", "A validar", 10);
            if (l.Count == 0) return 0;
            PhcSql sql = FonteFolhas as PhcSql;
            if (sql == null) { Log.Erro("Pedidos de NE: so funciona com o SQL do PHC."); return 0; }
            proxEscritaTeste = DateTime.MinValue;
            CicloEscritaTeste(false);   // alterações da plataforma ainda por gravar no PHC: já
            bool prod = cfg.Get("EscreverProducao", "0") == "1";
            foreach (KeyValuePair<string, Dictionary<string, object>> kv in l)
            {
                Dictionary<string, object> c = new Dictionary<string, object>();
                foreach (KeyValuePair<string, object> x in kv.Value) c[x.Key] = EscritaTeste.FS(x.Value);
                List<string> erros = new List<string>();
                List<Documento> priv = new List<Documento>();
                List<object> fl = (c.ContainsKey("folhas") ? c["folhas"] : null) as List<object> ?? new List<object>();
                List<string> ids = new List<string>();
                foreach (object o in fl) { Dictionary<string, object> fm = o as Dictionary<string, object>; if (fm != null) ids.Add(Txt(fm.ContainsKey("id") ? fm["id"] : null)); }
                Dictionary<string, Dictionary<string, object>> folhas = ids.Count > 0 ? fs.LerVarios("folhas", ids) : new Dictionary<string, Dictionary<string, object>>();
                foreach (object o in fl)
                {
                    Dictionary<string, object> fm = o as Dictionary<string, object>;
                    if (fm == null) continue;
                    string id = Txt(fm.ContainsKey("id") ? fm["id"] : null), num = Txt(fm.ContainsKey("numero") ? fm["numero"] : null);
                    string rot = "FO " + Regex.Replace(num, @"^FO-\d{4}-0*", "");
                    // alterações da plataforma ainda não gravadas no PHC
                    Dictionary<string, object> fr;
                    if (folhas.TryGetValue(id, out fr))
                    {
                        Dictionary<string, object> f = new Dictionary<string, object>();
                        foreach (KeyValuePair<string, object> x in fr) f[x.Key] = EscritaTeste.FS(x.Value);
                        DateTime? at = f.ContainsKey("atualizadoEm") ? f["atualizadoEm"] as DateTime? : null;
                        Dictionary<string, object> mp = f.ContainsKey(prod ? "phc" : "phcTeste") ? f[prod ? "phc" : "phcTeste"] as Dictionary<string, object> : null;
                        DateTime? em = mp != null && mp.ContainsKey("em") ? mp["em"] as DateTime? : null;
                        string por = f.ContainsKey("atualizadoPor") ? Txt(f["atualizadoPor"]) : "";
                        if (por != "phc" && at.HasValue && (!em.HasValue || at.Value > em.Value.AddSeconds(5)) && (mp != null || !id.StartsWith("phc-")))
                            erros.Add(rot + ": tem alteracoes na plataforma ainda nao gravadas no PHC. Tente daqui a 1 minuto.");
                    }
                    Match m = Regex.Match(num, @"(\d{4})-0*(\d+)$");
                    if (!m.Success) { erros.Add(rot + ": numero invalido."); continue; }
                    List<FolhaPHC> r;
                    sql.SoNumero = long.Parse(m.Groups[2].Value); sql.SoAno = int.Parse(m.Groups[1].Value);
                    try { r = sql.FolhasSeguintes(new Marca(), 1); } finally { sql.SoNumero = 0; }
                    if (r.Count == 0) { erros.Add(rot + ": nao encontrada no PHC."); continue; }
                    FolhaPHC fp = r[0];
                    Documento pv = Privado(fp); pv.Id = id + "/privado/phc"; priv.Add(pv);
                    if (fp.Fechada) erros.Add(rot + ": ja esta fechada (faturada) no PHC.");
                    decimal tot = Dec(fm.ContainsKey("total") ? fm["total"] : null);
                    List<object> lin = (fm.ContainsKey("linhas") ? fm["linhas"] : null) as List<object> ?? new List<object>();
                    bool igual = Math.Round(fp.TotalVenda, 2) == Math.Round(tot, 2) && fp.Linhas.Count == lin.Count;
                    for (int i = 0; igual && i < lin.Count; i++)
                    {
                        Dictionary<string, object> a = lin[i] as Dictionary<string, object> ?? new Dictionary<string, object>();
                        LinhaPHC b = fp.Linhas[i];
                        igual = Txt(a.ContainsKey("ref") ? a["ref"] : null) == (b.Ref ?? "").Trim()
                             && Math.Round(Dec(a.ContainsKey("qtd") ? a["qtd"] : null), 3) == Math.Round(b.Qtd, 3)
                             && Math.Round(Dec(a.ContainsKey("total") ? a["total"] : null), 2) == Math.Round(b.Total, 2);
                    }
                    if (!igual) erros.Add(rot + ": no PHC o total e " + fp.TotalVenda.ToString("0.00", CultureInfo.GetCultureInfo("pt-PT")) + " EUR com " + fp.Linhas.Count + " linhas (na pre-visualizacao era "
                        + tot.ToString("0.00", CultureInfo.GetCultureInfo("pt-PT")) + " EUR com " + lin.Count + " linhas).");
                }
                if (priv.Count > 0) fs.Gravar("folhas", priv);
                Documento p = new Documento { Id = kv.Key };
                if (erros.Count == 0)
                {
                    Dictionary<string, object> em = (c.ContainsKey("email") ? c["email"] : null) as Dictionary<string, object> ?? new Dictionary<string, object>();
                    Documento e = new Documento { Id = "ne-" + kv.Key };
                    e.Texto("tipo", "pedidoNE"); e.Texto("estado", "Pendente"); e.Texto("para", Txt(c.ContainsKey("para") ? c["para"] : null));
                    e.Texto("assunto", Txt(em.ContainsKey("assunto") ? em["assunto"] : null)); e.Texto("html", Txt(em.ContainsKey("html") ? em["html"] : null));
                    e.Texto("texto", Txt(em.ContainsKey("texto") ? em["texto"] : null)); e.Texto("assinaturaPng", ""); e.Texto("folhaId", ""); e.Texto("pedidoNE", kv.Key);
                    e.Texto("criadoPor", Txt(c.ContainsKey("criadoPor") ? c["criadoPor"] : null)); e.Data("criadoEm", DateTime.Now);
                    fs.Gravar("emails", new List<Documento> { e });
                    p.Texto("estado", "Enviado"); p.Data("enviadoEm", DateTime.Now); p.Texto("validacao", "");
                    Log.Info("Pedido de NE " + kv.Key.Substring(0, 6) + "...: valores confirmados com o PHC; email para " + Txt(c.ContainsKey("para") ? c["para"] : null) + ".");
                }
                else
                {
                    p.Texto("estado", "Recusado"); p.Texto("validacao", string.Join("\n", erros.ToArray()));
                    Log.Info("Pedido de NE " + kv.Key.Substring(0, 6) + "... recusado: " + string.Join(" | ", erros.ToArray()));
                }
                p.Data("validadoEm", DateTime.Now);
                fs.Gravar("pedidosNE", new List<Documento> { p });
                ContarEscritas(2 + priv.Count);
                n++;
            }
            if (n > 0) CicloEmails();
        }
        catch (Exception e) { Log.Erro("Falha ao validar pedidos de NE: " + e.Message); }
        return n;
    }

    // ---- pedidos de nota de encomenda: o cliente respondeu pelo link (pedidosNE notificar = 'sim') -> email ao Master.
    // O n.º e o documento passam para as folhas quando o Master abre a Faturação (a plataforma faz isso).
    public int CicloPedidosNE()
    {
        if (cfg.Simular) return 0;
        int n = 0;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            foreach (KeyValuePair<string, Dictionary<string, object>> e in fs.Consultar("pedidosNE", "notificar", "sim", 20))
            {
                Dictionary<string, object> c = e.Value;
                string cli = Firestore.Valor(c, "clienteNome"), ne = Firestore.Valor(c, "neNumero"), nome = Firestore.Valor(c, "respostaNome"), nota = Firestore.Valor(c, "respostaNota");
                List<string> fos = new List<string>();
                object fl;
                if (c.TryGetValue("folhas", out fl))
                {
                    List<object> lista = EscritaTeste.FS(fl) as List<object>;
                    if (lista != null)
                        foreach (object x in lista)
                        {
                            Dictionary<string, object> fm = x as Dictionary<string, object>;
                            object num;
                            if (fm != null && fm.TryGetValue("numero", out num)) fos.Add("FO " + Regex.Replace(Convert.ToString(num), @"^FO-\d{4}-0*", ""));
                        }
                }
                bool anexo = false;
                object an;
                if (c.TryGetValue("anexo", out an)) anexo = EscritaTeste.FS(an) is Dictionary<string, object>;
                string avisar = cfg.Get("EmailAvisos", cfg.Get("EmailCopiaOculta", ""));
                if (cfg.GetBool("EnviarEmails", false) && avisar != "")
                {
                    string assunto = "Nota de encomenda recebida - " + cli + (ne != "" ? " - " + ne : "");
                    string txt = cli + " enviou a nota de encomenda" + (ne != "" ? " n.o " + ne : "") + (anexo ? " (com documento anexado)" : "") + " para " + string.Join(", ", fos.ToArray()) + "." +
                        "\nEnviada por: " + nome + (nota != "" ? "\nObservacoes: " + nota : "") + "\n\nAbra a Faturacao na plataforma: as folhas passam para A faturar.";
                    try { Correio.Enviar(cfg, avisar, assunto, "<pre style=\"font-family:Arial,Helvetica,sans-serif;font-size:14px\">" + System.Net.WebUtility.HtmlEncode(txt) + "</pre>", txt); }
                    catch (Exception ex) { Log.Erro("Aviso da NE de " + cli + " nao enviado: " + ex.Message); }
                }
                Log.Info("Nota de encomenda recebida pelo link: " + cli + " " + ne + ".");
                Documento p = new Documento();
                p.Id = e.Key;
                p.Texto("notificar", "nao");
                fs.Gravar("pedidosNE", new List<Documento> { p });
                ContarEscritas(1);
                n++;
            }
        }
        catch (Exception e) { Log.Erro("Falha ao ver respostas aos pedidos de NE: " + e.Message); }
        return n;
    }

    public int CicloPropostas()
    {
        if (cfg.Simular) return 0;
        int n = 0;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            foreach (KeyValuePair<string, Dictionary<string, object>> e in fs.Consultar("propostas", "notificar", "sim", 20))
            {
                Dictionary<string, object> c = e.Value;
                string orcId = Firestore.Valor(c, "orcamentoId"), estado = Firestore.Valor(c, "estado"), numero = Firestore.Valor(c, "numero");
                string nome = Firestore.Valor(c, "respostaNome"), nota = Firestore.Valor(c, "respostaNota"), ne = Firestore.Valor(c, "respostaNE");
                if (orcId != "" && (estado == "Aceite" || estado == "Rejeitado"))
                {
                    Documento o = new Documento();
                    o.Id = orcId;
                    o.Texto("estado", estado);
                    o.Texto("respostaNome", nome); o.Texto("respostaNota", nota); o.Texto("respostaNE", ne);
                    o.Data("respondidoEm", DateTime.Now);
                    fs.Gravar("orcamentos", new List<Documento> { o });
                    string avisar = cfg.Get("EmailAvisos", cfg.Get("EmailCopiaOculta", ""));
                    if (cfg.GetBool("EnviarEmails", false) && avisar != "")
                    {
                        string cli = Firestore.Valor(c, "clienteNome");
                        string assunto = "Proposta " + numero + " " + (estado == "Aceite" ? "ACEITE" : "rejeitada") + " - " + cli;
                        string txt = "A proposta " + numero + " (" + cli + ") foi " + (estado == "Aceite" ? "ACEITE" : "rejeitada") + " por " + nome + "." +
                            (ne != "" ? "\nNota de encomenda: " + ne : "") + (nota != "" ? "\nObservacoes: " + nota : "") + "\n\nVeja em Orcamentos na plataforma.";
                        try { Correio.Enviar(cfg, avisar, assunto, "<pre style=\"font-family:Arial,Helvetica,sans-serif;font-size:14px\">" + System.Net.WebUtility.HtmlEncode(txt) + "</pre>", txt); }
                        catch (Exception ex) { Log.Erro("Aviso da proposta " + numero + " nao enviado: " + ex.Message); }
                    }
                    Log.Info("Proposta " + numero + " " + estado + " por " + nome + ".");
                }
                Documento p = new Documento();
                p.Id = e.Key;
                p.Texto("notificar", "nao");
                fs.Gravar("propostas", new List<Documento> { p });
                ContarEscritas(2);
                n++;
            }
        }
        catch (Exception e) { Log.Erro("Falha ao ver respostas as propostas: " + e.Message); }
        return n;
    }

    // ---- duração real das intervenções (mediana dos últimos 24 meses), uma vez por dia → listas/duracoes
    // Duração de uma FO = soma, por dia, das horas do funcionário que mais horas registou nesse dia
    // (a equipa trabalha em paralelo; não é a soma das horas de todos).
    public int CicloDuracoes(bool forcar)
    {
        if (!cfg.GetBool("ImportarFolhas", false) || FonteFolhas == null) return 0;
        string fMarca = Path.Combine(cfg.Pasta, "estado_duracoes.txt");
        string hoje = DateTime.Today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        if (!forcar && File.Exists(fMarca) && File.ReadAllText(fMarca).Trim() == hoje) return 0;
        try
        {
            List<DuracaoPHC> l = FonteFolhas.Duracoes(DateTime.Today.AddMonths(-24));
            Dictionary<string, Dictionary<DateTime, Dictionary<string, decimal>>> porFo = new Dictionary<string, Dictionary<DateTime, Dictionary<string, decimal>>>();
            Dictionary<string, DuracaoPHC> info = new Dictionary<string, DuracaoPHC>();
            foreach (DuracaoPHC x in l)
            {
                Dictionary<DateTime, Dictionary<string, decimal>> dias;
                if (!porFo.TryGetValue(x.Stamp, out dias)) { dias = new Dictionary<DateTime, Dictionary<string, decimal>>(); porFo[x.Stamp] = dias; info[x.Stamp] = x; }
                Dictionary<string, decimal> fun;
                if (!dias.TryGetValue(x.Dia.Date, out fun)) { fun = new Dictionary<string, decimal>(); dias[x.Dia.Date] = fun; }
                decimal h; fun.TryGetValue(x.Funcionario, out h); fun[x.Funcionario] = h + x.Horas;
            }
            Dictionary<string, List<decimal>> tipo = new Dictionary<string, List<decimal>>();
            Dictionary<string, Dictionary<string, List<decimal>>> cli = new Dictionary<string, Dictionary<string, List<decimal>>>();
            foreach (KeyValuePair<string, Dictionary<DateTime, Dictionary<string, decimal>>> fo in porFo)
            {
                decimal tot = 0;
                foreach (Dictionary<string, decimal> fun in fo.Value.Values) { decimal m = 0; foreach (decimal h in fun.Values) if (h > m) m = h; tot += m; }
                if (tot <= 0 || tot > 80) continue;
                string t = Tipo(info[fo.Key].Trab5);
                string c = "phc-" + info[fo.Key].ClienteNo;
                if (!tipo.ContainsKey(t)) tipo[t] = new List<decimal>();
                tipo[t].Add(tot);
                if (!cli.ContainsKey(c)) cli[c] = new Dictionary<string, List<decimal>>();
                if (!cli[c].ContainsKey(t)) cli[c][t] = new List<decimal>();
                cli[c][t].Add(tot);
            }
            Documento d = new Documento();
            d.Id = "duracoes";
            Documento dt = new Documento();
            foreach (KeyValuePair<string, List<decimal>> kv in tipo) dt.Mapa(kv.Key, Mediana(kv.Value));
            d.Mapa("porTipo", dt);
            Documento dc = new Documento();
            int nc = 0;
            foreach (KeyValuePair<string, Dictionary<string, List<decimal>>> kv in cli)
            {
                Documento m = new Documento();
                int n = 0;
                foreach (KeyValuePair<string, List<decimal>> t in kv.Value) if (t.Value.Count >= 2) { m.Mapa(t.Key, Mediana(t.Value)); n++; }
                if (n > 0) { dc.Mapa(kv.Key, m); nc++; }
            }
            d.Mapa("porCliente", dc);
            d.Inteiro("folhas", porFo.Count);
            d.Data("calculadoEm", DateTime.Now);
            if (cfg.Simular) Log.Info("SIMULACAO duracoes: " + d.Json);
            else { if (fs == null) fs = new Firestore(cfg); fs.Gravar("listas", new List<Documento> { d }); ContarEscritas(1); }
            File.WriteAllText(fMarca, hoje);
            Log.Info("Duracoes: " + porFo.Count + " folhas com tempos; " + tipo.Count + " tipos; " + nc + " clientes.");
            return porFo.Count;
        }
        catch (Exception e) { Log.Erro("Falha ao calcular as duracoes: " + e.Message); return 0; }
    }

    // mediana arredondada à meia hora, com o n.º de folhas
    static Documento Mediana(List<decimal> v)
    {
        v.Sort();
        decimal m = v.Count % 2 == 1 ? v[v.Count / 2] : (v[v.Count / 2 - 1] + v[v.Count / 2]) / 2;
        Documento d = new Documento();
        d.Decimal("h", Math.Max(0.5m, Math.Round(m * 2, MidpointRounding.AwayFromZero) / 2));
        d.Inteiro("n", v.Count);
        return d;
    }

    // ---- pedido de sincronizacao feito na plataforma (controlo/sincronizar: estado 'Pedido')
    public bool HaPedidoSincronizar()
    {
        if (cfg.Simular) return false;
        try
        {
            if (fs == null) fs = new Firestore(cfg);
            Dictionary<string, Dictionary<string, object>> r = fs.LerVarios("controlo", new List<string> { "sincronizar" });
            Dictionary<string, object> c;
            if (!r.TryGetValue("sincronizar", out c) || Firestore.Valor(c, "estado") != "Pedido") return false;
            Log.Info("Sincronizacao pedida na plataforma por " + Firestore.Valor(c, "pedidoPorNome") + ".");
            Documento d = new Documento();
            d.Id = "sincronizar";
            d.Texto("estado", "Em curso");
            d.Data("iniciadoEm", DateTime.Now);
            fs.Gravar("controlo", new List<Documento> { d });
            return true;
        }
        catch (Exception e) { Log.Erro("Falha ao ver pedidos de sincronizacao: " + e.Message); return false; }
    }
    public void ConcluirPedido()
    {
        try
        {
            Documento d = new Documento();
            d.Id = "sincronizar";
            d.Texto("estado", "Concluído");
            d.Texto("resultado", ultimoErro == "" || ultimoErro == "quota" ? "OK" + (ultimoErro == "quota" ? " (limite diário de escritas atingido)" : "") : "Erro: " + ultimoErro);
            d.Data("concluidoEm", DateTime.Now);
            fs.Gravar("controlo", new List<Documento> { d });
            ContarEscritas(2);
        }
        catch (Exception e) { Log.Erro("Falha ao concluir o pedido de sincronizacao: " + e.Message); }
    }

    // /apagar-testes [SIM]: documentos criados na plataforma antes do corte (DataCorte) — folhas (não as vindas do PHC),
    // guias e compras — são testes: lista-os e, com SIM, apaga-os (com os n.º de série e as reservas que tinham na plataforma)
    // e põe a numeração das folhas igual à última FO do PHC.
    public List<string> ApagarTestes(bool apagar)
    {
        List<string> o = new List<string>();
        DateTime corte;
        if (!DateTime.TryParseExact(cfg.Get("DataCorte", "").Trim(), new[] { "yyyy-MM-dd", "yyyy-MM-dd HH:mm" }, CultureInfo.InvariantCulture, DateTimeStyles.AssumeLocal, out corte))
            throw new Exception("DataCorte em falta no PontePHC.ini.");
        if (fs == null) fs = new Firestore(cfg);
        Dictionary<string, decimal> resF = new Dictionary<string, decimal>(), resG = new Dictionary<string, decimal>();
        List<string> folhas = new List<string>(), guias = new List<string>(), registos = new List<string>();
        Func<object, string> T = x => x == null ? "" : Convert.ToString(x, CultureInfo.InvariantCulture);
        Func<Dictionary<string, object>, string, decimal> Nm = (x, k) => x != null && x.ContainsKey(k) && x[k] is decimal ? (decimal)x[k] : 0m;
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarDiferente("folhas", "criadoPor", "phc", 1000))
        {
            if (kv.Key.StartsWith("phc-")) continue;
            Dictionary<string, object> f = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> c in kv.Value) f[c.Key] = EscritaTeste.FS(c.Value);
            if (!f.ContainsKey("criadoEm") || !(f["criadoEm"] is DateTime) || (DateTime)f["criadoEm"] >= corte) continue;
            string est = f.ContainsKey("estado") ? T(f["estado"]) : "";
            o.Add("Folha " + (f.ContainsKey("numero") ? T(f["numero"]) : kv.Key) + " · " + (f.ContainsKey("clienteNome") ? T(f["clienteNome"]) : "") + " · " + est +
                  (f.ContainsKey("contratoNumero") ? " · contrato " + T(f["contratoNumero"]) : ""));
            folhas.Add(kv.Key);
            if (est != "Faturada" && est != "Anulada" && f.ContainsKey("materiais") && f["materiais"] is List<object>)
                foreach (object m in (List<object>)f["materiais"])
                {
                    Dictionary<string, object> x = m as Dictionary<string, object>;
                    string art = x != null && x.ContainsKey("artigoId") ? T(x["artigoId"]) : "";
                    if (art != "") resF[art] = (resF.ContainsKey(art) ? resF[art] : 0m) + Nm(x, "qtd");
                }
        }
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarAntes("guias", "criadoEm", corte, 500))
        {
            Dictionary<string, object> g = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> c in kv.Value) g[c.Key] = EscritaTeste.FS(c.Value);
            string est = g.ContainsKey("estado") ? T(g["estado"]) : "";
            o.Add("Guia " + (g.ContainsKey("numero") && T(g["numero"]) != "" ? T(g["numero"]) : kv.Key) + " · " + (g.ContainsKey("clienteNome") ? T(g["clienteNome"]) : "") + " · " + est);
            guias.Add(kv.Key);
            if (est != "Fechada" && est != "Anulada" && g.ContainsKey("linhas") && g["linhas"] is List<object>)
                foreach (object l in (List<object>)g["linhas"])
                {
                    Dictionary<string, object> x = l as Dictionary<string, object>;
                    string art = x != null && x.ContainsKey("artigoId") ? T(x["artigoId"]) : "";
                    decimal saldo = Nm(x, "qtd") - Nm(x, "consumido") - Nm(x, "devolvido");
                    if (art != "" && saldo > 0) resG[art] = (resG.ContainsKey(art) ? resG[art] : 0m) + saldo;
                }
        }
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.ConsultarAntes("registos", "criadoEm", corte, 500))
        {
            o.Add("Compra " + Firestore.Valor(kv.Value, "documento") + " · " + Firestore.Valor(kv.Value, "fornecedorNome") + " · " + Firestore.Valor(kv.Value, "estado"));
            registos.Add(kv.Key);
        }
        int ano = DateTime.Now.Year;
        long maior = FonteFolhas.MaiorNumero(ano);
        o.Add(folhas.Count + " folhas, " + guias.Count + " guias e " + registos.Count + " compras de antes de " + corte.ToString("yyyy-MM-dd") + ".");
        o.Add("Numeracao: a proxima folha da plataforma passa a ser a FO " + (maior + 1) + " (ultima no PHC: " + maior + ").");
        if (!apagar) { o.Add("Nada foi apagado. Para apagar: PontePHC.exe /apagar-testes SIM"); return o; }
        // n.º de série presos a estas guias/folhas
        List<string> series = new List<string>();
        foreach (string g in guias) foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.Consultar("series", "guiaId", g, 100)) if (!series.Contains(kv.Key)) series.Add(kv.Key);
        foreach (string f in folhas) foreach (KeyValuePair<string, Dictionary<string, object>> kv in fs.Consultar("series", "folhaId", f, 100)) if (!series.Contains(kv.Key)) series.Add(kv.Key);
        // reservas na plataforma
        List<Documento> arts = new List<Documento>();
        foreach (KeyValuePair<string, decimal> kv in resF) { Documento d = new Documento { Id = kv.Key }; d.Incrementar("resFolhas", -kv.Value); arts.Add(d); }
        foreach (KeyValuePair<string, decimal> kv in resG)
        {
            Documento d = arts.Find(x => x.Id == kv.Key);
            if (d == null) { d = new Documento { Id = kv.Key }; arts.Add(d); }
            d.Incrementar("resGuias", -kv.Value);
        }
        for (int i = 0; i < arts.Count; i += 100) fs.Gravar("artigos", arts.GetRange(i, Math.Min(100, arts.Count - i)));
        List<string> apagarF = new List<string>(folhas);
        foreach (string f in folhas) { apagarF.Add(f + "/privado/phc"); apagarF.Add(f + "/privado/valores"); }
        List<string> apagarR = new List<string>(registos);
        foreach (string r in registos) apagarR.Add(r + "/privado/valores");
        for (int i = 0; i < apagarF.Count; i += 200) fs.Apagar("folhas", apagarF.GetRange(i, Math.Min(200, apagarF.Count - i)));
        for (int i = 0; i < guias.Count; i += 200) fs.Apagar("guias", guias.GetRange(i, Math.Min(200, guias.Count - i)));
        for (int i = 0; i < apagarR.Count; i += 200) fs.Apagar("registos", apagarR.GetRange(i, Math.Min(200, apagarR.Count - i)));
        for (int i = 0; i < series.Count; i += 200) fs.Apagar("series", series.GetRange(i, Math.Min(200, series.Count - i)));
        Documento ct = new Documento { Id = "folhas-" + ano };
        ct.Inteiro("valor", maior);
        fs.Gravar("contadores", new List<Documento> { ct });
        o.Add("Apagado. " + series.Count + " n.º de serie libertados; reservas de " + arts.Count + " artigos acertadas; proxima folha: FO " + (maior + 1) + ".");
        Log.Info("Testes apagados: " + folhas.Count + " folhas, " + guias.Count + " guias, " + registos.Count + " compras; contador folhas-" + ano + " = " + maior + ".");
        return o;
    }

    void AcertarContador(int ano)
    {
        long maior = FonteFolhas.MaiorNumero(ano);
        Dictionary<string, Dictionary<string, object>> c = fs.LerVarios("contadores", new List<string> { "folhas-" + ano });
        long atual = 0;
        Dictionary<string, object> campos;
        if (c.TryGetValue("folhas-" + ano, out campos)) long.TryParse(Firestore.Valor(campos, "valor"), out atual);
        if (atual >= maior) return;
        Documento d = new Documento();
        d.Id = "folhas-" + ano;
        d.Inteiro("valor", maior);
        fs.Gravar("contadores", new List<Documento> { d });
        Log.Info("Numeracao das folhas " + ano + " acertada: a proxima folha criada na plataforma sera a " + (maior + 1) + ".");
    }

    public void Preparar()
    {
        Log.Limpar();
        Log.Info("PontePHC a iniciar. Projeto Firebase: " + cfg.Get("FirebaseProjeto", "climatizacao-c482a") +
                 (cfg.Simular ? " (SIMULACAO: nada e enviado)" : "") +
                 ". Clientes: " + (cfg.GetBool("Clientes", true) ? "sim" : "nao") +
                 (cfg.Get("ClientesFiltro", "") != "" ? " (filtro: " + cfg.Get("ClientesFiltro", "") + ")" : ""));
        if (!cfg.Simular && fs == null) fs = new Firestore(cfg);
    }

    int EscritasHoje()
    {
        if (!File.Exists(fQuota)) return 0;
        string[] p = File.ReadAllText(fQuota).Trim().Split('|');
        return p.Length == 2 && p[0] == DateTime.Now.ToString("yyyy-MM-dd") ? int.Parse(p[1]) : 0;
    }

    void ContarEscritas(int n)
    {
        File.WriteAllText(fQuota, DateTime.Now.ToString("yyyy-MM-dd") + "|" + (EscritasHoje() + n));
    }

    HashSet<long> Enviados()
    {
        if (enviados != null) return enviados;
        enviados = new HashSet<long>();
        if (File.Exists(fEnviados))
            foreach (string l in File.ReadAllLines(fEnviados)) { long n; if (long.TryParse(l.Trim(), out n)) enviados.Add(n); }
        return enviados;
    }

    void MarcarEnviados(List<ClientePHC> l)
    {
        StringBuilder sb = new StringBuilder();
        foreach (ClientePHC c in l) if (Enviados().Add(c.No)) sb.Append(c.No).Append("\r\n");
        if (sb.Length > 0) File.AppendAllText(fEnviados, sb.ToString());
    }

    // Envia um lote; devolve o numero de documentos enviados.
    public List<string> EnviarEstabelecimentos(bool enviar)
    {
        List<string> o = new List<string>();
        PhcSql sql = fonte as PhcSql;
        if (sql == null) { o.Add("So funciona com o SQL do PHC."); return o; }
        List<ClientePHC> l;
        try { l = sql.Estabelecimentos(); }
        catch (Exception e) { o.Add("Erro a ler os estabelecimentos no PHC: " + e.GetType().Name + ": " + e.Message); return o; }
        o.Add(l.Count + " estabelecimentos ativos (estab > 0).");
        for (int i = 0; i < Math.Min(10, l.Count); i++) o.Add("  " + l[i].No + "/" + l[i].Estab + "  " + l[i].Nome + "  " + l[i].Morada + "  " + l[i].Local);
        if (!enviar) { o.Add("Nada foi enviado. Para enviar: PontePHC.exe /estabelecimentos enviar"); return o; }
        if (fs == null) fs = new Firestore(cfg);
        int n = 0;
        try { for (int i = 0; i < l.Count; i += 200) n += Enviar(l.GetRange(i, Math.Min(200, l.Count - i))); }
        catch (Exception e) { o.Add("Erro ao enviar (ja enviados " + n + "): " + e.GetType().Name + ": " + e.Message); return o; }
        o.Add(n + " enviados para a plataforma (clientes/phc-<n.º>-<estab>).");
        return o;
    }

    int Enviar(List<ClientePHC> l)
    {
        List<Documento> docs = new List<Documento>();
        foreach (ClientePHC c in l) if (c.Nome.Trim() != "") docs.Add(Converter(c));
        if (cfg.Simular)
        {
            foreach (Documento d in docs) Log.Info("SIMULACAO: enviaria clientes/" + d.Id);
            return docs.Count;
        }
        if (!File.Exists(fInicio)) File.WriteAllText(fInicio, DateTime.Today.ToString("yyyy-MM-dd"));
        fs.Gravar("clientes", docs);
        ContarEscritas(docs.Count);
        MarcarEnviados(l);
        return docs.Count;
    }

    public static Documento Converter(ClientePHC c)
    {
        Documento d = new Documento();
        d.Id = "phc-" + c.No + (c.Estab != 0 ? "-" + c.Estab : "");
        string pais; bool valido;
        string nif = Regras.Nif(c.Ncont, out pais, out valido);
        string nome = Regex.Replace(c.Nome, @"\s+", " ").Trim();
        d.Texto("nome", nome);
        d.Texto("nomePesquisa", Regras.Normalizar(nome));
        d.Lista("pesquisa", Regras.Tokens(nome, c.Local));
        d.Texto("nif", nif);
        d.Texto("nifPais", pais);
        d.Bool("nifValido", valido);
        d.Texto("morada", c.Morada);
        d.Texto("codigoPostal", c.CodPost);
        d.Texto("localidade", c.Local);
        d.Texto("telefone", c.Telefone);
        d.Texto("email", c.Email);
        d.Texto("contacto", c.Contacto);
        d.Bool("ativo", !c.Inativo);
        d.Texto("origem", "phc");
        d.Texto("phcId", c.No.ToString());
        d.Inteiro("estab", c.Estab);
        return d;
    }

    // Um ciclo: envia, em lotes, os clientes criados/alterados no PHC desde a ultima vez.
    public int Ciclo()
    {
        int enviados = 0;
        try
        {
            if (!cfg.GetBool("Clientes", true)) return 0;
            int lote = Math.Min(500, Math.Max(1, cfg.GetInt("Lote", 400)));
            int limite = cfg.GetInt("MaxEscritasPorDia", 15000);
            Marca m = Marca.Ler(fMarca);
            while (true)
            {
                int livres = limite - EscritasHoje();
                if (livres <= 0)
                {
                    if (ultimoErro != "quota") Log.Info("Limite diario de escritas atingido (" + limite + "). Continua amanha.");
                    ultimoErro = "quota";
                    break;
                }
                List<ClientePHC> l = fonte.Seguintes(m, Math.Min(lote, livres));
                if (l.Count == 0) break;
                int n = Enviar(l);
                ClientePHC u = l[l.Count - 1];
                m.Data = u.Data; m.Hora = u.Hora; m.No = u.No * 1000 + u.Estab;
                if (!cfg.Simular) m.Gravar(fMarca);
                enviados += n;
                if (l.Count < Math.Min(lote, livres)) break;
                if (cfg.Simular && enviados >= 2000) { Log.Info("SIMULACAO: parado aos 2000 clientes."); break; }
            }
            // Clientes que passaram a ter faturas/dossiers de climatizacao nos ultimos dias (a ficha nao mudou).
            int livres2 = limite - EscritasHoje();
            if (livres2 > 0 && !(cfg.Simular && enviados >= 2000))
            {
                List<ClientePHC> novos = fonte.ComDocumentosRecentes(DateTime.Today.AddDays(-cfg.GetInt("DiasDocumentos", 3)), Enviados(), Math.Min(lote, livres2));
                if (novos.Count > 0)
                {
                    enviados += Enviar(novos);
                    Log.Info((cfg.Simular ? "SIMULACAO: " : "") + novos.Count + " clientes com documentos recentes.");
                }
            }
            if (enviados > 0) Log.Info((cfg.Simular ? "SIMULACAO: " : "") + enviados + " clientes " + (cfg.Simular ? "seriam enviados" : "enviados") + ". Marca: " + m);
            if (ultimoErro != "quota") ultimoErro = "";
        }
        catch (Exception e)
        {
            string msg = e.GetType().Name + ": " + e.Message;
            if (msg != ultimoErro) Log.Erro("Falha na sincronizacao de clientes: " + msg + (enviados > 0 ? " (" + enviados + " enviados antes da falha)" : ""));
            ultimoErro = msg;
        }
        return enviados;
    }

    public string TestarFirebase()
    {
        if (fs == null) fs = new Firestore(cfg);
        return fs.Testar();
    }

    public string UltimoErro { get { return ultimoErro; } }

    public void Recomecar()
    {
        if (File.Exists(fMarca)) File.Delete(fMarca);
        if (File.Exists(fInicio)) File.Delete(fInicio);
        if (File.Exists(fEnviados)) File.Delete(fEnviados);
        string ff = Path.Combine(cfg.Pasta, "estado_folhas.txt");
        if (File.Exists(ff)) File.Delete(ff);
    }
}

// ---------------------------------------------------------------- servico Windows
class Servico : ServiceBase
{
    Thread fio;
    volatile bool parar;
    public static string FicheiroConfig;

    public Servico() { ServiceName = "PontePHC"; }

    protected override void OnStart(string[] args)
    {
        parar = false;
        fio = new Thread(Correr);
        fio.IsBackground = true;
        fio.Start();
    }

    protected override void OnStop()
    {
        parar = true;
        if (fio != null) fio.Join(10000);
        Log.Info("PontePHC parado.");
    }

    public void Correr()
    {
        Motor m = null;
        while (!parar && m == null)
        {
            try
            {
                Config cfg = new Config(FicheiroConfig);
                m = new Motor(cfg);
                m.Preparar();
                int intervalo = Math.Max(1, cfg.GetInt("IntervaloMinutos", 10)) * 60;
                while (!parar)
                {
                    m.CicloCompleto();
                    // ate ao proximo ciclo (10 min):
                    //  - campainha (controlo/campainha; a plataforma toca-a ao criar guias, compras, emails, avisos ou ao pedir
                    //    a sincronizacao): de 15 em 15 s das 8h as 20h de 2.a a 6.a; fora disso de 5 em 5 min
                    //    (CampainhaSegundos, CampainhaForaSegundos, HorarioInicio, HorarioFim no PontePHC.ini).
                    //    Se mudou: pedido de sincronizacao, guias e compras novas para o PHC, emails e avisos
                    //  - codigo AT: de 10 em 10 s, so enquanto houver guia gravada no PHC a espera do codigo
                    //  - respostas as propostas (o cliente nao tem conta: nao toca a campainha): de 2 em 2 min no horario, 5 min fora
                    // Sem campainha, tudo e tratado no ciclo completo.
                    DateTime fim = DateTime.Now.AddSeconds(intervalo);
                    DateTime proxCampainha = DateTime.MinValue, proxCodigos = DateTime.MinValue, proxPropostas = DateTime.Now.AddMinutes(2);
                    while (!parar && DateTime.Now < fim)
                    {
                        for (int i = 0; i < 10 && !parar && DateTime.Now < fim; i++) Thread.Sleep(500);
                        if (parar) break;
                        DateTime agora = DateTime.Now;
                        bool horario = m.EmHorario(agora);
                        if (agora >= proxCodigos) { proxCodigos = agora.AddSeconds(10); m.CicloCodigosRapido(); }
                        if (agora >= proxCampainha)
                        {
                            proxCampainha = agora.AddSeconds(horario ? m.CampainhaSegundos : m.CampainhaForaSegundos);
                            if (m.TocouCampainha())
                            {
                                if (m.HaPedidoSincronizar()) { m.CicloCompleto(true); m.ConcluirPedido(); m.CicloValidarNE(); }
                                else { m.CicloGuiasRapido(); m.CicloValidarNE(); m.CicloEmails(); m.CicloAvisos(); }
                            }
                        }
                        if (agora >= proxPropostas) { proxPropostas = agora.AddMinutes(horario ? 2 : 5); m.CicloPropostas(); m.CicloPedidosNE(); }
                        // indicadores (dashboard): uma vez por dia, a partir das 3h (HoraIndicadores)
                        if (m.HoraDosIndicadores()) { try { m.CicloIndicadores(2); } catch (Exception e) { Log.Erro("Indicadores: " + e.Message); File.WriteAllText(Path.Combine(cfg.Pasta, "estado_indicadores.txt"), DateTime.Today.ToString("yyyy-MM-dd")); } }
                    }
                }
            }
            catch (Exception e)
            {
                Log.Erro("Nao foi possivel iniciar: " + e.GetType().Name + ": " + e.Message + ". Nova tentativa dentro de 5 minutos.");
                m = null;
                for (int i = 0; i < 600 && !parar; i++) Thread.Sleep(500);
            }
        }
    }

    public void PararConsola() { parar = true; }
}

// ---------------------------------------------------------------- arranque
static class Programa
{
    static string LerOculto()
    {
        StringBuilder sb = new StringBuilder();
        while (true)
        {
            ConsoleKeyInfo k = Console.ReadKey(true);
            if (k.Key == ConsoleKey.Enter) break;
            if (k.Key == ConsoleKey.Backspace) { if (sb.Length > 0) sb.Length--; continue; }
            if (k.KeyChar != '\0') sb.Append(k.KeyChar);
        }
        Console.WriteLine();
        return sb.ToString();
    }

    static int GuardarSenha(string fcfg, string chave)
    {
        if (chave != "SqlSenha" && chave != "SmtpSenha") { Console.WriteLine("Chave invalida. Use: SqlSenha ou SmtpSenha"); return 1; }
        Console.Write("Valor para " + chave + " (nao aparece no ecra): ");
        string a = LerOculto();
        Console.Write("Repita: ");
        string b = LerOculto();
        if (a != b || a == "") { Console.WriteLine("Os valores nao coincidem ou estao vazios. Nada foi gravado."); return 1; }
        byte[] c = System.Security.Cryptography.ProtectedData.Protect(Encoding.UTF8.GetBytes(a), Config.Entropia,
            System.Security.Cryptography.DataProtectionScope.LocalMachine);
        string linha = chave + "=dpapi:" + Convert.ToBase64String(c);
        List<string> ls = new List<string>(File.ReadAllLines(fcfg, Encoding.UTF8));
        bool feito = false;
        for (int i = 0; i < ls.Count; i++)
        {
            string t = ls[i].TrimStart('#', ';', ' ');
            if (t.StartsWith(chave + "=", StringComparison.OrdinalIgnoreCase)) { ls[i] = linha; feito = true; break; }
        }
        if (!feito) ls.Add(linha);
        File.WriteAllLines(fcfg, ls.ToArray(), new UTF8Encoding(false));
        Console.WriteLine(chave + " gravada (cifrada) em " + Path.GetFileName(fcfg) + ".");
        return 0;
    }

    // aceita «1799», «FO-2026-1799» ou «1799/2026» (fica com o último grupo de algarismos)
    static long Numero(string x)
    {
        MatchCollection m = Regex.Matches(x ?? "", "[0-9]+");
        if (m.Count == 0) throw new Exception("«" + x + "» nao e um numero. Exemplo: /teste-clonar 114 1799 2026");
        return long.Parse(m[x.Contains("/") ? 0 : m.Count - 1].Value);
    }

    static int Main(string[] args)
    {
        string pasta = AppDomain.CurrentDomain.BaseDirectory;
        string fcfg = Path.Combine(pasta, "PontePHC.ini");
        string arg0 = args.Length > 0 ? args[0] : "";
        if (arg0.StartsWith("/config="))   // usado nos testes automaticos
        {
            fcfg = Path.GetFullPath(arg0.Substring(8));
            pasta = Path.GetDirectoryName(fcfg);
            List<string> resto = new List<string>(args);
            resto.RemoveAt(0);
            args = resto.ToArray();
        }
        Log.Pasta = pasta;
        Servico.FicheiroConfig = fcfg;

        if (!Environment.UserInteractive && args.Length == 0)
        {
            ServiceBase.Run(new Servico());
            return 0;
        }

        Log.Consola = true;
        if (!File.Exists(fcfg)) { Console.WriteLine("Falta o ficheiro PontePHC.ini nesta pasta."); return 1; }
        try
        {
            string cmd = args.Length > 0 ? args[0].ToLowerInvariant() : "";
            if (cmd == "/senha" && args.Length == 2) return GuardarSenha(fcfg, args[1]);
            Config cfg = new Config(fcfg);
            Motor m = new Motor(cfg);

            if (cmd == "/testar-sql")
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql != null) Console.WriteLine("Colunas da tabela cl: " + string.Join(", ", sql.ListaColunas().ToArray()));
                Console.WriteLine("Clientes a enviar (com estabelecimentos" + (cfg.GetBool("IgnorarInativos", true) ? ", sem inativos" : "") +
                                  (cfg.Get("ClientesFiltro", "") != "" ? ", com o filtro " + cfg.Get("ClientesFiltro", "") : "") + "): " + m.Fonte.Total());
                List<ClientePHC> l = m.Fonte.Seguintes(new Marca(), 5);
                foreach (ClientePHC c in l)
                {
                    string pais; bool ok;
                    string nif = Regras.Nif(c.Ncont, out pais, out ok);
                    Console.WriteLine("  n." + c.No + "  " + c.Nome + "  NIF " + nif + (ok ? "" : " (invalido)") + "  " + c.Local + "  alterado " + c.Data.ToString("yyyy-MM-dd") + " " + c.Hora);
                }
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/valores" && args.Length >= 2 && args[1].Contains("."))
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                string[] tc = args[1].ToLowerInvariant().Split('.');
                int nd = args.Length >= 3 ? int.Parse(args[2]) : 0;
                Console.WriteLine("Valores mais frequentes de " + args[1] + (nd > 0 ? " na serie " + nd : "") + ":");
                foreach (string v in sql.ValoresDossier(tc[0], tc[1], nd)) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/valores" && args.Length == 2)
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                Console.WriteLine("Valores mais frequentes de cl." + args[1] + (cfg.Get("ClientesFiltro", "") != "" ? " (com o filtro atual)" : "") + ":");
                foreach (string v in sql.Valores(args[1])) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/series")
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.ListaSeries()) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/campos" && args.Length >= 2)
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.CamposPreenchidos(int.Parse(args[1]))) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/dossier" && args.Length >= 2)
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.VerDossier(int.Parse(args[1]), args.Length >= 3 ? long.Parse(args[2]) : 0)) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/estabelecimentos")
            {
                foreach (string v in m.EnviarEstabelecimentos(args.Length >= 2 && args[1].ToLowerInvariant() == "enviar")) Console.WriteLine(v);
                return 0;
            }
            if (cmd == "/cliente" && args.Length >= 2)
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.VerCliente(Numero(args[1]), args.Length >= 3 ? (int)Numero(args[2]) : 0)) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/artigo" && args.Length >= 2)
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.VerArtigo(args[1])) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/procurar" && args.Length >= 2)
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.ProcurarArtigos(string.Join(" ", args, 1, args.Length - 1))) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/guias")
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.ResumoGuias()) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/guias-abertas")
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.GuiasAbertas()) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/fo" && args.Length >= 2)
            {
                long nfo = Numero(args[1]);
                int afo = args.Length >= 3 && Regex.IsMatch(args[2], @"^\d{4}$") ? int.Parse(args[2]) : DateTime.Today.Year;
                bool env = args[args.Length - 1].ToLowerInvariant() == "enviar";
                foreach (string v in m.DiagnosticoFO(nfo, afo, env)) Console.WriteLine(v);
                if (!env) Console.WriteLine("Nada foi enviado. Para atualizar ja a plataforma: PontePHC.exe /fo " + nfo + " " + afo + " enviar");
                return 0;
            }
            if (cmd == "/fechadas")
            {
                bool apl = args.Length >= 2 && args[1].ToLowerInvariant() == "aplicar";
                foreach (string v in m.Fechadas(apl)) Console.WriteLine(v);
                return 0;
            }
            if (cmd == "/corrigir-mo")
            {
                bool apl = args.Length >= 2 && args[1].ToLowerInvariant() == "aplicar";
                foreach (string v in m.CorrigirMO(apl)) Console.WriteLine(v);
                return 0;
            }
            if (cmd == "/refolhas" && args.Length == 2)
            {
                // Volta a ler do PHC as FO alteradas desde a data indicada (na próxima sincronização).
                DateTime desde;
                if (!DateTime.TryParseExact(args[1], "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out desde))
                { Console.WriteLine("Use: PontePHC.exe /refolhas AAAA-MM-DD"); return 1; }
                Marca mr = new Marca { Data = desde.AddDays(-1), Hora = "99:99:99", No = -1 };
                mr.Gravar(Path.Combine(cfg.Pasta, "estado_folhas.txt"));
                Console.WriteLine("As FO alteradas no PHC desde " + desde.ToString("dd-MM-yyyy") + " vao ser lidas de novo na proxima sincronizacao (botao PHC na plataforma ou ate 5 minutos).");
                return 0;
            }
            if (cmd == "/familias")
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.ListaFamilias()) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/armazens")
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.ListaArmazens()) Console.WriteLine(v);
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/testar-email" && args.Length >= 2)
            {
                Correio.Enviar(cfg, args[1], "Teste da plataforma Climatizacao",
                    "<p>Este e um email de teste enviado pela <b>PontePHC</b> (servidor " + Environment.MachineName + ").</p><p>Se o recebeu, o envio de emails da plataforma esta a funcionar.</p>",
                    "Este e um email de teste enviado pela PontePHC (servidor " + Environment.MachineName + ").\r\nSe o recebeu, o envio de emails da plataforma esta a funcionar.");
                Console.WriteLine("Email de teste entregue ao servidor " + cfg.Get("SmtpServidor", "") + " para " + args[1] + ". Veja a caixa de correio (e o spam).");
                return 0;
            }
            if (cmd == "/testar-firebase")
            {
                Console.WriteLine(m.TestarFirebase());
                Console.WriteLine("Ligacao segura, certificado da Google e chave de servico OK. Nada foi enviado.");
                return 0;
            }
            if (cmd == "/escrever-teste")
            {
                m.Preparar();
                bool prodX = cfg.Get("EscreverProducao", "0") == "1";
                Console.WriteLine(m.CicloEscritaTeste(true) + " documentos gravados/atualizados " + (prodX ? "na base de PRODUCAO (EscreverProducao=1)" : "na base de testes. Nada foi alterado na base de producao") + " (veja o registo).");
                return 0;
            }
            if (cmd == "/apagar-testes")
            {
                // folhas, guias e compras criados na plataforma antes do corte: sem SIM só lista
                bool sim2 = args.Length > 1 && args[1].ToUpperInvariant() == "SIM";
                try { foreach (string x in m.ApagarTestes(sim2)) Console.WriteLine(x); }
                catch (Exception e) { Console.WriteLine("ERRO: " + e.Message); return 1; }
                return 0;
            }
            if (cmd == "/producao-verificar")
            {
                // confirma as chaves da produção e a ligação, sem escrever nada
                try { foreach (string x in new EscritaTeste(cfg, true).VerificarProducao()) Console.WriteLine(x); }
                catch (Exception e) { Console.WriteLine("NAO ESTA PRONTO: " + e.Message); return 1; }
                return 0;
            }
            if (cmd == "/reenviar-artigos")
            {
                // esquece o que já foi enviado e volta a enviar todos os artigos do armazém AC (com custo e PVP)
                foreach (string fx in new[] { "estado_artigos.txt", "estado_artigos_enviados.txt" })
                {
                    string px = Path.Combine(cfg.Pasta, fx);
                    if (File.Exists(px)) File.Delete(px);
                }
                m.Preparar();
                int na2 = m.CicloArtigos();
                Console.WriteLine(na2 + " artigos enviados (stock, custo e PVP).");
                return m.UltimoErro == "" ? 0 : 2;
            }
            if (cmd == "/artigo-app" && args.Length >= 2)
            {
                // o que está no Firebase para esta referência (artigo e privado/custo), só leitura
                Firestore fsa = new Firestore(cfg);
                string ida = Motor.IdArtigo(string.Join(" ", args, 1, args.Length - 1));
                foreach (string[] sub in new[] { new[] { "artigos", ida }, new[] { "artigos/" + ida + "/privado", "custo" } })
                {
                    Dictionary<string, Dictionary<string, object>> r = fsa.LerVarios(sub[0], new List<string> { sub[1] });
                    Console.WriteLine("--- " + sub[0] + "/" + sub[1]);
                    if (!r.ContainsKey(sub[1])) { Console.WriteLine("  (nao existe)"); continue; }
                    foreach (KeyValuePair<string, object> kv in r[sub[1]]) { object vx = EscritaTeste.FS(kv.Value); Console.WriteLine("  " + kv.Key + " = " + (vx is decimal ? ((decimal)vx).ToString(CultureInfo.InvariantCulture) : Convert.ToString(vx))); }
                }
                Console.WriteLine("Nada foi enviado.");
                return 0;
            }
            if (cmd == "/sincronizar")
            {
                m.Preparar();
                int n = m.Ciclo();
                int nf = m.CicloFolhas();
                int na = m.CicloArtigos();
                int neq = m.CicloEquipamentos();
                if (neq > 0) Console.WriteLine(neq + " equipamentos em armazem enviados.");
                int nfo = m.CicloFornecedores(true);
                if (nfo > 0) Console.WriteLine(nfo + " fornecedores enviados.");
                int ne = m.CicloEmails();
                int np = m.CicloPropostas();
                if (np > 0) Console.WriteLine(np + " respostas a propostas.");
                int nne = m.CicloPedidosNE();
                if (nne > 0) Console.WriteLine(nne + " notas de encomenda recebidas pelo link.");
                if (cfg.GetBool("EnviarEmails", false)) Console.WriteLine(ne + " emails enviados.");
                if (cfg.GetBool("ImportarArtigos", false)) Console.WriteLine(((cfg.Simular || cfg.GetBool("SimularArtigos", false)) ? "SIMULACAO: " : "") + na + " artigos com alteracoes.");
                bool simF = cfg.Simular || cfg.GetBool("SimularFolhas", false);
                if (cfg.GetBool("ImportarFolhas", false)) Console.WriteLine((simF ? "SIMULACAO: " : "") + nf + " folhas de obra " + (simF ? "seriam enviadas." : "enviadas."));
                Console.WriteLine((cfg.Simular ? "SIMULACAO: " : "") + n + " clientes " + (cfg.Simular ? "seriam enviados (nada enviado; veja Simular no .ini)." : "enviados."));
                return m.UltimoErro == "" || m.UltimoErro == "quota" ? 0 : 2;
            }
            if (cmd == "/duracoes")
            {
                m.Preparar();
                int n = m.CicloDuracoes(true);
                Console.WriteLine((cfg.Simular ? "SIMULACAO: " : "") + "duracao real calculada a partir de " + n + " folhas com tempos (ultimos 24 meses). Veja o registo.");
                return 0;
            }
            if (cmd == "/avisos")
            {
                Console.WriteLine("EnviarAvisos=" + cfg.Get("EnviarAvisos", "1") + " (avisos no telemovel pelo Firebase Cloud Messaging)");
                Console.WriteLine("A enviar os pendentes... " + m.CicloAvisos() + " telemovel(eis) avisado(s). Veja o registo.");
                return 0;
            }
            if (cmd == "/emails")
            {
                Console.WriteLine("EnviarEmails=" + cfg.Get("EnviarEmails", "0") + "  EmailsTeste=" + cfg.Get("EmailsTeste", "") + "  SmtpServidor=" + cfg.Get("SmtpServidor", "") + "  EmailCopiaOculta=" + cfg.Get("EmailCopiaOculta", ""));
                foreach (string est in new string[] { "Pendente", "Erro", "Enviado" })
                {
                    List<KeyValuePair<string, Dictionary<string, object>>> l = m.Emails(est);
                    Console.WriteLine(est + ": " + l.Count + (l.Count == 20 ? "+" : ""));
                    foreach (KeyValuePair<string, Dictionary<string, object>> e in l)
                        Console.WriteLine("  " + e.Key + " | " + Firestore.Valor(e.Value, "folhaNumero") + " | para " + Firestore.Valor(e.Value, "para") + " | " + Firestore.Valor(e.Value, "erro"));
                }
                if (cfg.GetBool("EnviarEmails", false)) Console.WriteLine("A enviar os pendentes... " + m.CicloEmails() + " enviados.");
                else Console.WriteLine("EnviarEmails nao esta a 1 no PontePHC.ini: nada e enviado.");
                return 0;
            }
            if (cmd == "/teste-preparar")
            {
                foreach (string v in new EscritaTeste(cfg).Preparar()) Console.WriteLine(v);
                return 0;
            }
            if (cmd == "/teste-escrever-rm")
            {
                if (args.Length < 2) { Console.WriteLine("Uso: PontePHC.exe /teste-escrever-rm ID   (o id da compra na plataforma: registos.html?id=XXXX)"); return 1; }
                foreach (string v in new EscritaTeste(cfg).EscreverRM(new Firestore(cfg), args[1].Trim())) Console.WriteLine(v);
                Console.WriteLine("Nada foi alterado no Firebase nem na base de producao.");
                return 0;
            }
            if (cmd == "/teste-escrever-fo" || cmd == "/teste-escrever-guia")
            {
                if (args.Length < 2) { Console.WriteLine("Uso: PontePHC.exe " + cmd + " ID   (o id da " + (cmd == "/teste-escrever-fo" ? "folha" : "guia") + " na plataforma: o que aparece no endereco, ...?id=XXXX)"); return 1; }
                EscritaTeste et = new EscritaTeste(cfg);
                Firestore fsx = new Firestore(cfg);
                List<string> r = cmd == "/teste-escrever-fo" ? et.EscreverFO(fsx, args[1].Trim()) : et.EscreverGuia(fsx, args[1].Trim());
                foreach (string v in r) Console.WriteLine(v);
                Console.WriteLine("Nada foi alterado no Firebase nem na base " + et.BaseLeitura + ".");
                return 0;
            }
            if (cmd == "/fo-modelo")
            {
                int serie = args.Length >= 2 ? (int)Numero(args[1]) : 114;
                List<string> r = new EscritaTeste(cfg).Modelo(serie, 300);
                string f = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "modelo_" + serie + ".txt");
                File.WriteAllLines(f, r.ToArray(), Encoding.UTF8);
                Console.WriteLine("Gravado em " + f + " (" + r.Count + " linhas). Nada foi alterado no PHC.");
                return 0;
            }
            if (cmd == "/indicadores")
            {
                // calcula já os indicadores; /indicadores 12 recalcula os últimos 12 meses (por omissão 2: este e o anterior)
                int nm = args.Length >= 2 ? (int)Numero(args[1]) : 2;
                foreach (string v in m.CicloIndicadores(nm)) Console.WriteLine(v);
                return 0;
            }
            if (cmd == "/reservas" && args.Length >= 2)
            {
                bool acertar = args[args.Length - 1].ToLowerInvariant() == "acertar";
                string alvo = string.Join(" ", args, 1, args.Length - (acertar ? 2 : 1));
                foreach (string v in m.Reservas(alvo, acertar)) Console.WriteLine(v);
                if (alvo.ToUpperInvariant() != "TODAS")
                {
                    PhcSql sqlr = m.Fonte as PhcSql;
                    if (sqlr != null) foreach (string v in sqlr.DetalheReservasPHC(alvo)) Console.WriteLine(v);
                }
                return 0;
            }
            if (cmd == "/reservas-fo")
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.ReservasFO()) Console.WriteLine(v);
                Console.WriteLine("Nada foi alterado.");
                return 0;
            }
            if (cmd == "/teste-diferencas")
            {
                if (args.Length < 5) { Console.WriteLine("Uso: PontePHC.exe /teste-diferencas SERIE N_TESTE ANO N_ORIGINAL   (ex.: /teste-diferencas 114 2 2026 1799)"); return 1; }
                foreach (string v in new EscritaTeste(cfg).Diferencas((int)Numero(args[1]), Numero(args[2]), (int)Numero(args[3]), Numero(args[4]))) Console.WriteLine(v);
                Console.WriteLine("Nada foi alterado.");
                return 0;
            }
            if (cmd == "/teste-gatilhos")
            {
                foreach (string v in new EscritaTeste(cfg).GatilhosTexto()) Console.WriteLine(v);
                Console.WriteLine("Nada foi alterado.");
                return 0;
            }
            if (cmd == "/teste-ver" || cmd == "/teste-apagar")
            {
                if (args.Length < 4) { Console.WriteLine("Uso: PontePHC.exe /teste-ver SERIE N_TESTE ANO [N_ORIGINAL]   ou   /teste-apagar SERIE NUMERO ANO"); return 1; }
                EscritaTeste et = new EscritaTeste(cfg);
                List<string> r = cmd == "/teste-ver"
                    ? et.Ver((int)Numero(args[1]), Numero(args[2]), args.Length >= 5 ? Numero(args[4]) : 0, (int)Numero(args[3]))
                    : et.Apagar((int)Numero(args[1]), Numero(args[2]), (int)Numero(args[3]));
                foreach (string v in r) Console.WriteLine(v);
                return 0;
            }
            if (cmd == "/teste-ligacao" || cmd == "/teste-comparar" || cmd == "/teste-clonar")
            {
                EscritaTeste et = new EscritaTeste(cfg);
                List<string> r;
                if (cmd == "/teste-ligacao") r = et.Ligacao();
                else if (cmd == "/teste-comparar") r = et.Comparar();
                else
                {
                    if (args.Length < 3) { Console.WriteLine("Uso: PontePHC.exe /teste-clonar SERIE NUMERO [ANO]   (ex.: /teste-clonar 114 1788 2026)"); return 1; }
                    r = et.Clonar((int)Numero(args[1]), Numero(args[2]), args.Length >= 4 ? (int)Numero(args[3]) : 0);
                }
                foreach (string v in r) Console.WriteLine(v);
                if (cmd != "/teste-clonar") Console.WriteLine("Nada foi alterado.");
                return 0;
            }
            if (cmd == "/estrutura" && args.Length >= 2)
            {
                PhcSql sql = m.Fonte as PhcSql;
                if (sql == null) { Console.WriteLine("So funciona com o SQL do PHC."); return 1; }
                foreach (string v in sql.Estrutura(int.Parse(args[1]))) Console.WriteLine(v);
                Console.WriteLine("Nada foi alterado.");
                return 0;
            }
            if (cmd == "/verificar-pedido")
            {
                m.Preparar();
                if (m.HaPedidoSincronizar()) { m.CicloCompleto(true); m.ConcluirPedido(); Console.WriteLine("Pedido de sincronizacao atendido."); }
                else Console.WriteLine("Sem pedido de sincronizacao.");
                return 0;
            }
            if (cmd == "/recomecar")
            {
                m.Recomecar();
                Console.WriteLine("Marca apagada: na proxima sincronizacao todos os clientes sao enviados de novo.");
                return 0;
            }
            if (cmd != "")
            {
                Console.WriteLine("Comandos:");
                Console.WriteLine("  PontePHC.exe                    corre na consola (Ctrl+C para parar)");
                Console.WriteLine("  PontePHC.exe /testar-sql        mostra colunas, total e 5 clientes do PHC; nada e enviado");
                Console.WriteLine("  PontePHC.exe /series            series de faturas e dossiers (para SeriesFaturas/SeriesDossiers)");
                Console.WriteLine("  PontePHC.exe /dossier SERIE [N]  mostra um dossier completo (o ultimo, ou o numero N)");
                Console.WriteLine("  PontePHC.exe /campos SERIE      que campos de texto estao preenchidos numa serie (ex.: 114)");
                Console.WriteLine("  PontePHC.exe /artigo REF        ficha do artigo, stock por armazem e quantidades em dossiers");
                Console.WriteLine("  PontePHC.exe /armazens          armazens e stock de cada um");
                Console.WriteLine("  PontePHC.exe /procurar TEXTO    artigos com TEXTO na referencia ou designacao, e stock por armazem");
                Console.WriteLine("  PontePHC.exe /guias             como sao usadas as Guias 111 (estado, origem, armazens, viaturas)");
                Console.WriteLine("  PontePHC.exe /guias-abertas     linhas das Guias 111 abertas (levado e ja passado para FO)");
                Console.WriteLine("  PontePHC.exe /emails            emails da plataforma (pendentes, com erro, enviados) e envia os pendentes");
                Console.WriteLine("  PontePHC.exe /familias          familias de artigos (e as de ar condicionado que a ponte usa)");
                Console.WriteLine("  PontePHC.exe /corrigir-mo [aplicar]  folhas com tempos de varias pessoas no mesmo dia (equipa e deslocacao); com aplicar, reescreve as abertas no PHC");
                Console.WriteLine("  PontePHC.exe /avisos            envia ja os avisos no telemovel pendentes (mensagens das folhas)");
                Console.WriteLine("  PontePHC.exe /estrutura SERIE   colunas, gatilhos e ultimos documentos de uma serie (preparacao da Fase 5)");
                Console.WriteLine("  PontePHC.exe /duracoes          calcula ja a duracao real media das intervencoes (normalmente 1 vez por dia)");
                Console.WriteLine("  PontePHC.exe /reservas-fo       linhas das FO abertas: quais reservam material no PHC (rescli), da NetWorker e do PHC");
                Console.WriteLine("  PontePHC.exe /teste-preparar    Fase 5: cria na base de TESTES as tabelas U_ e colunas que faltam (so estrutura)");
                Console.WriteLine("  PontePHC.exe /apagar-testes [SIM]  lista (e com SIM apaga) folhas, guias e compras da plataforma de antes de DataCorte e acerta a numeracao das folhas");
                Console.WriteLine("  PontePHC.exe /producao-verificar  Fase 5: confirma EscreverProducao, BaseProducaoPHC e DataCorte e a ligacao a producao (nao escreve nada)");
                Console.WriteLine("  PontePHC.exe /teste-ligacao     Fase 5: liga a base de testes (BaseTestePHC, omissao TESTE) e mostra o que tem");
                Console.WriteLine("  PontePHC.exe /teste-comparar    Fase 5: compara colunas e gatilhos das tabelas dos dossiers entre producao e testes");
                Console.WriteLine("  PontePHC.exe /teste-clonar SERIE NUMERO [ANO]   Fase 5: copia um documento real para a base de TESTES (so la escreve)");
                Console.WriteLine("  PontePHC.exe /teste-ver SERIE N_TESTE ANO [N_ORIGINAL]   Fase 5: mostra o documento de teste e o original lado a lado");
                Console.WriteLine("  PontePHC.exe /teste-apagar SERIE NUMERO ANO   Fase 5: apaga um documento da base de TESTES");
                Console.WriteLine("  PontePHC.exe /teste-gatilhos    Fase 5: texto dos gatilhos (triggers) dos dossiers e do stock na base de TESTES");
                Console.WriteLine("  PontePHC.exe /teste-diferencas SERIE N_TESTE ANO N_ORIGINAL   Fase 5: campos diferentes entre o documento de teste e o original");
                Console.WriteLine("  PontePHC.exe /valores COLUNA    valores mais frequentes de uma coluna dos clientes (ex.: tipo)");
                Console.WriteLine("  PontePHC.exe /valores bo.COLUNA SERIE   idem para dossiers (ex.: bo.tabela1 114)");
                Console.WriteLine("  PontePHC.exe /testar-firebase   testa a ligacao ao Firebase e a chave; nada e enviado");
                Console.WriteLine("  PontePHC.exe /testar-email DESTINO  envia um email de teste pelo Exchange");
                Console.WriteLine("  PontePHC.exe /sincronizar       faz uma sincronizacao agora");
                Console.WriteLine("  PontePHC.exe /recomecar         volta a enviar todos os clientes na proxima vez");
                Console.WriteLine("  PontePHC.exe /senha SqlSenha    grava a senha do SQL, cifrada (ou SmtpSenha)");
                return 1;
            }
            Servico s = new Servico();
            Console.CancelKeyPress += delegate(object o, ConsoleCancelEventArgs e) { e.Cancel = true; s.PararConsola(); };
            Console.WriteLine("PontePHC a correr na consola. Ctrl+C para parar.");
            s.Correr();
            return 0;
        }
        catch (Exception e)
        {
            Log.Erro(e.GetType().Name + ": " + e.Message);
            return 1;
        }
    }
}
