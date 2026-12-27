import java.io.*; import java.net.*; import java.nio.file.*; import java.security.*; import java.util.*; import javax.net.ssl.*;
public class Server {
  static class P{String name="Bot";boolean bot=true;int hp=100,k,d;long dead,safe,hurt,last;OutputStream out;}
  static P[] p=new P[8]; static int[] score=new int[2]; static long end,over;
  public static void main(String[] a)throws Exception{
    for(int i=0;i<8;i++){p[i]=new P();p[i].name="Bot"+(i+1);} reset();
    String port=System.getenv("PORT");ServerSocket ss;
    if(port!=null){ss=new ServerSocket(Integer.parseInt(port));System.out.println("Listening on "+port);}
    else{
      KeyStore ks=KeyStore.getInstance("PKCS12");try(var in=new FileInputStream("key.p12")){ks.load(in,"changeit".toCharArray());}
      var km=KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());km.init(ks,"changeit".toCharArray());
      var c=SSLContext.getInstance("TLS");c.init(km.getKeyManagers(),null,null);
      ss=c.getServerSocketFactory().createServerSocket(8443);
    }
    if(port==null)for(var n:Collections.list(NetworkInterface.getNetworkInterfaces()))for(var x:Collections.list(n.getInetAddresses()))
      if(x instanceof Inet4Address)System.out.println("Open https://"+x.getHostAddress()+":8443");
    new Timer(true).schedule(new TimerTask(){public void run(){tick();}},0,200);
    while(true){Socket s=ss.accept();new Thread(()->{try(s){serve(s);}catch(Exception e){}}).start();}
  }
  static synchronized void reset(){score=new int[2];over=0;end=now()+600000;for(P q:p){q.k=q.d=0;q.hp=100;q.dead=0;q.safe=now()+3000;}}
  static long now(){return System.currentTimeMillis();}
  static String line(InputStream in)throws IOException{var b=new StringBuilder();int c;while((c=in.read())!='\n'){if(c<0||b.length()>8000)throw new EOFException();if(c!='\r')b.append((char)c);}return b.toString();}
  static void serve(Socket s)throws Exception{
    s.setTcpNoDelay(true);var in=new BufferedInputStream(s.getInputStream());var out=s.getOutputStream();
    String[] req=line(in).split(" ");String key=null,h;
    while(!(h=line(in)).isEmpty())if(h.toLowerCase().startsWith("sec-websocket-key:"))key=h.substring(18).trim();
    if(key==null){
      Path root=Path.of("web").toAbsolutePath(),f=root.resolve(req[1].equals("/")?"index.html":req[1].substring(1).split("\\?")[0]).normalize();
      boolean ok=f.startsWith(root)&&Files.isRegularFile(f);byte[] b=ok?Files.readAllBytes(f):new byte[0];
      String t=f.toString().endsWith(".js")?"text/javascript":f.toString().endsWith(".html")?"text/html":"application/octet-stream";
      out.write(("HTTP/1.1 "+(ok?"200 OK":"404 Not Found")+"\r\nContent-Type: "+t+"\r\nContent-Length: "+b.length+"\r\nConnection: close\r\n\r\n").getBytes());out.write(b);out.flush();return;
    }
    String acc=Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes()));
    out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+acc+"\r\n\r\n").getBytes());out.flush();
    var d=new DataInputStream(in);int id=-1;
    try{while(true){
      int op=d.readUnsignedByte()&15,n=d.readUnsignedByte()&127;if(n==126)n=d.readUnsignedShort();else if(n==127)break;
      byte[] m=new byte[4],b=new byte[n];d.readFully(m);d.readFully(b);for(int i=0;i<n;i++)b[i]^=m[i%4];
      if(op==8)break;if(op!=1)continue;id=handle(id,new String(b,"UTF-8"),out);
    }}finally{if(id>=0)leave(id);}
  }
  static synchronized void leave(int i){p[i].out=null;p[i].bot=true;p[i].name="Bot"+(i+1);roster();}
  static int host(){for(int i=0;i<8;i++)if(!p[i].bot)return i;return -1;}
  static synchronized int handle(int id,String msg,OutputStream out){
    String[] a=msg.split(" ");
    if(a[0].equals("J")&&id<0){
      int t=a[2].equals("1")?4:0;
      for(int j=0;j<8;j++){int i=(t+j)%8;if(p[i].bot){P q=p[i];q.bot=false;q.out=out;q.name=a[1].replaceAll("\\W","");if(host()==i&&humans()==1)reset();send(out,"W "+i);roster();return i;}}
    }
    if(id<0)return id;
    if(a[0].equals("T"))send(out,msg);
    else if(a[0].equals("P")||a[0].equals("G")){int who=Integer.parseInt(a[1]);if(owns(id,who))for(P q:p)if(q.out!=null&&q.out!=out)send(q.out,msg);}
    else if(a[0].equals("H")){
      int s=Integer.parseInt(a[1]),v=Integer.parseInt(a[2]),dmg=Math.max(0,Math.min(100,Integer.parseInt(a[3])));P A=p[s],V=p[v];
      if(owns(id,s)&&over==0&&s/4!=v/4&&A.dead==0&&V.dead==0&&now()>V.safe){
        V.hp-=dmg;V.hurt=now();
        if(V.hp<=0){V.hp=0;V.dead=now()+4000;V.d++;A.k++;score[s/4]++;all("K "+s+" "+v);if(score[s/4]>=40)over=now()+10000;}
        roster();
      }
    }
    return id;
  }
  static boolean owns(int id,int who){return who==id||(id==host()&&p[who].bot);}
  static int humans(){int n=0;for(P q:p)if(!q.bot)n++;return n;}
  static synchronized void tick(){
    long t=now();if(over==0&&t>end)over=t+10000;if(over!=0&&t>over){reset();all("N");}
    for(int i=0;i<8;i++){P q=p[i];if(q.dead!=0&&t>q.dead){q.dead=0;q.hp=100;q.safe=t+3000;all("D "+i);}
      else if(q.dead==0&&q.hp<100&&t-q.hurt>5000)q.hp=Math.min(100,q.hp+2);}
    roster();
  }
  static void roster(){var b=new StringBuilder("R "+score[0]+" "+score[1]+" "+Math.max(0,(end-now())/1000)+" "+(over>0?1:0)+" "+host());
    for(P q:p)b.append(" "+q.name+","+q.hp+","+q.k+","+q.d+","+(q.bot?1:0));all(b.toString());}
  static void all(String m){for(P q:p)if(q.out!=null)send(q.out,m);}
  static void send(OutputStream o,String m){try{byte[] b=m.getBytes("UTF-8");var f=new ByteArrayOutputStream();f.write(129);
    if(b.length<126)f.write(b.length);else{f.write(126);f.write(b.length>>8);f.write(b.length&255);}f.write(b);o.write(f.toByteArray());o.flush();}catch(IOException e){}}
}
