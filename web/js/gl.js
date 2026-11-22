// Lasteast Cut — WebGL2 compositor: color pipeline, effect passes, transitions, blending
const VS = `#version 300 es
in vec2 p; out vec2 uv; uniform mat3 M;
void main(){ uv=p; vec3 q=M*vec3(p,1.); gl_Position=vec4(q.xy,0.,1.); }`;
const HEAD = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 uv; out vec4 o; uniform sampler2D T; uniform vec2 R; uniform float time;
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float luma(vec3 c){ return dot(c,vec3(.2126,.7152,.0722)); }
vec4 tex(vec2 u){ return texture(T,u); }
`;

const COLOR = HEAD + `
uniform sampler2D CURVE; uniform sampler3D LUT; uniform float useLut, lutMix, lutSize, useCurve, split, hslOn;
uniform float exposure, contrast, brightness, saturation, vibrance, temp, tint, highlights, shadows, whites, blacks, gam;
uniform vec3 lift, gammaW, gain; uniform vec3 hsl[8]; uniform vec2 flip;
vec3 rgb2hsv(vec3 c){ vec4 K=vec4(0.,-1./3.,2./3.,-1.); vec4 p=mix(vec4(c.bg,K.wz),vec4(c.gb,K.xy),step(c.b,c.g)); vec4 q=mix(vec4(p.xyw,c.r),vec4(c.r,p.yzx),step(p.x,c.r)); float d=q.x-min(q.w,q.y); float e=1e-10; return vec3(abs(q.z+(q.w-q.y)/(6.*d+e)),d/(q.x+e),q.x); }
vec3 hsv2rgb(vec3 c){ vec4 K=vec4(1.,2./3.,1./3.,3.); vec3 p=abs(fract(c.xxx+K.xyz)*6.-K.www); return c.z*mix(K.xxx,clamp(p-K.xxx,0.,1.),c.y); }
void main(){
  vec2 st=uv; if(flip.x>.5) st.x=1.-st.x; if(flip.y>.5) st.y=1.-st.y;
  vec4 c=texture(T,st); float a=c.a; if(a<1e-5){ o=vec4(0.); return; }
  vec3 x=c.rgb/a;
  if(uv.x>=split){
    x*=exp2(exposure);
    x*=vec3(1.+temp*.12, 1.-tint*.08, 1.-temp*.12); x*=vec3(1.+tint*.04,1.,1.+tint*.04);
    x+=brightness*.18;
    x=(x-.5)*(1.+contrast)+.5;
    float L=luma(x);
    float ws=1.-smoothstep(0.,.55,L), wh=smoothstep(.45,1.,L);
    x+= shadows*.28*ws + highlights*.28*wh;
    float lo=-blacks*.12, hi=1.-whites*.12; x=(x-lo)/max(.05,hi-lo);
    x=(1.+gain)*(x+lift*(1.-x));
    x=pow(max(x,0.),1./max(vec3(.05),1.+gammaW));
    x=pow(max(x,0.),vec3(1./max(.05,gam)));
    L=luma(x);
    x=mix(vec3(L),x,1.+saturation);
    float s=max(x.r,max(x.g,x.b))-min(x.r,min(x.g,x.b));
    x=mix(vec3(L),x,1.+vibrance*(1.-s));
    if(hslOn>.5){
      vec3 hv=rgb2hsv(clamp(x,0.,1.));
      float cs[8]=float[8](0.,30.,60.,120.,180.,240.,270.,315.);
      float dh=0., ds=0., dl=0.;
      for(int i=0;i<8;i++){ float d=abs(hv.x*360.-cs[i]); d=min(d,360.-d); float w=clamp(1.-d/40.,0.,1.)*smoothstep(0.,.15,hv.y); dh+=w*hsl[i].x; ds+=w*hsl[i].y; dl+=w*hsl[i].z; }
      hv.x=fract(hv.x+dh/360.); hv.y=clamp(hv.y*(1.+ds),0.,1.); hv.z=clamp(hv.z*(1.+dl*.5),0.,1.);
      x=hsv2rgb(hv);
    }
    x=clamp(x,0.,1.);
    if(useCurve>.5) x=vec3(texture(CURVE,vec2(x.r,.5)).r, texture(CURVE,vec2(x.g,.5)).g, texture(CURVE,vec2(x.b,.5)).b);
    if(useLut>.5){ vec3 lc=x*((lutSize-1.)/lutSize)+.5/lutSize; x=mix(x,texture(LUT,lc).rgb,lutMix); }
  }
  o=vec4(clamp(x,0.,1.)*a,a);
}`;

// effects: each operates on premultiplied source-space texture
const FX = {
  blurH: `uniform float radius; void main(){ vec4 s=vec4(0.); float w=0.; float r=max(radius,.001); for(int i=-12;i<=12;i++){ float f=float(i)/12.*r; float g=exp(-float(i*i)/72.); s+=tex(uv+vec2(f/R.x,0.))*g; w+=g;} o=s/w; }`,
  blurV: `uniform float radius; void main(){ vec4 s=vec4(0.); float w=0.; float r=max(radius,.001); for(int i=-12;i<=12;i++){ float f=float(i)/12.*r; float g=exp(-float(i*i)/72.); s+=tex(uv+vec2(0.,f/R.y))*g; w+=g;} o=s/w; }`,
  dblur: `uniform vec2 dir; void main(){ vec4 s=vec4(0.); for(int i=0;i<24;i++){ float f=float(i)/23.-.5; s+=tex(uv+dir*f/R); } o=s/24.; }`,
  glowPick: `uniform float threshold; void main(){ vec4 c=tex(uv); vec3 x=c.rgb/max(c.a,1e-4); float l=luma(x); o=vec4(x*smoothstep(threshold,threshold+.15,l)*c.a,c.a*smoothstep(threshold,threshold+.15,l)); }`,
  addMix: `uniform sampler2D B; uniform float amount; void main(){ vec4 a=tex(uv); vec4 b=texture(B,uv); o=vec4(min(a.rgb+b.rgb*amount,vec3(1.)),max(a.a,b.a*amount)); }`,
  lens: `uniform float amount, zoom; void main(){ vec2 c=uv-.5; float r2=dot(c*vec2(R.x/R.y,1.),c*vec2(R.x/R.y,1.)); vec2 u=.5+c*(1.+amount*r2)/zoom; if(u.x<0.||u.y<0.||u.x>1.||u.y>1.){o=vec4(0.);return;} o=tex(u); }`,
  chroma_ab: `uniform float amount; void main(){ vec2 c=uv-.5; vec2 d=c*amount*.04; vec4 g=tex(uv); o=vec4(tex(uv+d).r,g.g,tex(uv-d).b,g.a); }`,
  grain: `uniform float amount, size; void main(){ vec4 c=tex(uv); vec2 g=floor(uv*R/max(size,1.)); float n=hash(g+fract(time*7.13)*91.)-.5; o=vec4(clamp(c.rgb+n*amount*.35*c.a,0.,1.),c.a); }`,
  vhs: `uniform float amount; void main(){ float t=time; float line=floor(uv.y*R.y/2.); float wob=(hash(vec2(line,floor(t*30.)))-.5)*.004*amount + sin(uv.y*40.+t*6.)*.0015*amount; vec2 u=uv+vec2(wob,0.); float sh=.006*amount; vec4 c=vec4(tex(u+vec2(sh,0.)).r,tex(u).g,tex(u-vec2(sh,0.)).b,tex(u).a); float scan=.85+.15*sin(uv.y*R.y*1.5); float n=hash(uv*R+t)*.12*amount; vec3 x=c.rgb*mix(1.,scan,amount)+n*c.a; x=mix(x,x*vec3(1.05,.98,1.08),amount); float band=smoothstep(.0,.02,abs(fract(uv.y-t*.15)-.5)); x*=mix(1.,.85+.15*band,amount); o=vec4(clamp(x,0.,1.),c.a); }`,
  glitch: `uniform float amount, block, speed; void main(){ float t=floor(time*speed*12.); vec2 b=floor(uv*vec2(block*.5,block)); float r=hash(b+t); vec2 u=uv; if(r<amount*.35) u.x+=(hash(b.yx+t)-.5)*.25*amount; float sh=amount*.02*(hash(vec2(t,1.))-.5); vec4 c=vec4(tex(u+vec2(sh,0.)).r,tex(u).g,tex(u-vec2(sh,0.)).b,tex(u).a); if(hash(vec2(floor(uv.y*60.),t))<amount*.06) c.rgb=c.rgb.gbr; o=c; }`,
  rgbsplit: `uniform vec2 off; void main(){ vec4 g=tex(uv); vec4 r=tex(uv+off/R); vec4 b=tex(uv-off/R); o=vec4(r.r,g.g,b.b,max(g.a,max(r.a,b.a))); }`,
  noise: `uniform float amount, mono; void main(){ vec4 c=tex(uv); vec3 n=vec3(hash(uv*R+time*13.),hash(uv*R+time*17.+3.),hash(uv*R+time*19.+7.))-.5; if(mono>.5) n=vec3(n.x); o=vec4(clamp(c.rgb+n*amount*c.a,0.,1.),c.a); }`,
  sharpen: `uniform float amount, radius; void main(){ vec2 d=radius/R; vec4 c=tex(uv); vec4 b=(tex(uv+vec2(d.x,0.))+tex(uv-vec2(d.x,0.))+tex(uv+vec2(0.,d.y))+tex(uv-vec2(0.,d.y)))*.25; o=vec4(clamp(c.rgb+(c.rgb-b.rgb)*amount*2.,0.,c.a),c.a); }`,
  vignette: `uniform float amount, size, soft, roundness; void main(){ vec4 c=tex(uv); vec2 d=(uv-.5)*vec2(mix(1.,R.x/R.y,roundness),1.); float v=smoothstep(size,size-max(soft,.01),length(d)*1.4); o=vec4(c.rgb*mix(1.,v,amount),c.a); }`,
  pixelate: `uniform float size; void main(){ vec2 s=max(size,1.)/R; o=tex((floor(uv/s)+.5)*s); }`,
  mosaic: `uniform float size; void main(){ vec2 p=uv*R/max(size,2.); vec2 r=vec2(1.,1.732); vec2 h=r*.5; vec2 a=mod(p,r)-h; vec2 b=mod(p-h,r)-h; vec2 g=dot(a,a)<dot(b,b)?a:b; vec2 cell=p-g; vec4 c=tex(cell*max(size,2.)/R); float edge=smoothstep(.42,.5,length(g)); o=vec4(c.rgb*(1.-edge*.25),c.a); }`,
  chromakey: `uniform vec3 key; uniform float sim, smooth_, spill; vec2 uvc(vec3 c){ return vec2(-.169*c.r-.331*c.g+.5*c.b, .5*c.r-.419*c.g-.081*c.b); } void main(){ vec4 c=tex(uv); vec3 x=c.rgb/max(c.a,1e-4); float d=distance(uvc(x),uvc(key)); float m=smoothstep(sim*.5,sim*.5+max(smooth_*.5,.001),d); float sp=pow(smoothstep(sim*.5,sim*.5+max(spill*.5,.001),d),1.5); float l=luma(x); x=mix(vec3(l),x,sp); o=vec4(x*c.a*m,c.a*m); }`,
  maskApply: `uniform sampler2D MASK; uniform float threshold, feather, mode, blurAmt; uniform vec3 fill; uniform vec2 mflip; uniform sampler2D BG; void main(){ vec4 c=tex(uv); vec2 mu=uv; if(mflip.x>.5) mu.x=1.-mu.x; if(mflip.y>.5) mu.y=1.-mu.y; vec4 mk=texture(MASK,mu); float m=max(mk.r,mk.a*step(mk.r+mk.g+mk.b,.001)); m=smoothstep(threshold-feather*.5,threshold+feather*.5+.001,m); if(mode<.5){ o=c*m; } else if(mode<1.5){ o=mix(vec4(fill,1.),c,m); } else { vec4 b=texture(BG,uv); o=mix(b,c,m); } }`,
  objremove: `uniform vec4 rect; uniform float feather; void main(){ vec4 c=tex(uv); vec2 a=rect.xy, b=rect.xy+rect.zw; if(uv.x<a.x||uv.y<a.y||uv.x>b.x||uv.y>b.y){ o=c; return; } vec2 q=(uv-a)/max(rect.zw,vec2(1e-4)); vec2 e=1.5/R; vec4 L=tex(vec2(a.x-e.x,uv.y)), Rr=tex(vec2(b.x+e.x,uv.y)), B=tex(vec2(uv.x,a.y-e.y)), Tt=tex(vec2(uv.x,b.y+e.y)); vec4 c00=tex(a-e), c10=tex(vec2(b.x+e.x,a.y-e.y)), c01=tex(vec2(a.x-e.x,b.y+e.y)), c11=tex(b+e); vec4 coons=(1.-q.x)*L+q.x*Rr+(1.-q.y)*B+q.y*Tt-((1.-q.x)*(1.-q.y)*c00+q.x*(1.-q.y)*c10+(1.-q.x)*q.y*c01+q.x*q.y*c11); coons+=vec4(vec3(hash(uv*R+3.)-.5)*.02,0.); float ed=min(min(q.x,1.-q.x),min(q.y,1.-q.y)); float w=smoothstep(0.,max(feather,.001),ed); o=mix(c,clamp(coons,0.,1.),w); }`,
  regionFx: `uniform vec4 rect; uniform float size, mode; void main(){ vec4 c=tex(uv); vec2 a=rect.xy, b=rect.xy+rect.zw; vec2 q=(uv-a)/max(rect.zw,vec2(1e-4)); float inside=step(0.,q.x)*step(q.x,1.)*step(0.,q.y)*step(q.y,1.); float el=1.-smoothstep(.85,1.,length((q-.5)*2.)); if(inside*el<.01){o=c;return;} vec4 r; if(mode<.5){ vec2 s=max(size,2.)/R; r=tex((floor(uv/s)+.5)*s); } else { vec4 s=vec4(0.); for(int i=-4;i<=4;i++) for(int j=-4;j<=4;j++) s+=tex(uv+vec2(i,j)*size*.5/R); r=s/81.; } o=mix(c,r,inside*el); }`,
};

const PLACE = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D T; uniform float opacity; uniform vec4 crop;
void main(){ vec2 u=vec2(uv.x,1.-uv.y); if(u.x<crop.x||u.x>1.-crop.y||(1.-u.y)<crop.z||(1.-u.y)>1.-crop.w){o=vec4(0.);return;} o=texture(T,u)*opacity; }`;

const BLEND = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D A; uniform sampler2D B; uniform int mode;
vec3 ov(vec3 a,vec3 b){ return mix(2.*a*b,1.-2.*(1.-a)*(1.-b),step(.5,a)); }
void main(){ vec4 d=texture(A,uv); vec4 s=texture(B,uv); vec3 sc=s.rgb/max(s.a,1e-4); vec3 dc=d.rgb/max(d.a,1e-4); vec3 m;
 if(mode==0){ o=s+d*(1.-s.a); return; }
 if(mode==1) m=min(dc+sc,1.); else if(mode==2) m=dc*sc; else if(mode==3) m=1.-(1.-dc)*(1.-sc); else if(mode==4) m=ov(dc,sc); else if(mode==5) m=min(dc,sc); else if(mode==6) m=max(dc,sc); else m=abs(dc-sc);
 vec3 r=mix(sc,m,d.a); o=vec4(r*s.a+d.rgb*(1.-s.a), s.a+d.a*(1.-s.a)); }`;

const TRANS = HEAD.replace('uniform sampler2D T;', 'uniform sampler2D T; uniform sampler2D A; uniform sampler2D B;') + `
uniform float p, dir, intensity; uniform int kind;
vec4 a(vec2 u){ return (u.x<0.||u.y<0.||u.x>1.||u.y>1.)?vec4(0.):texture(A,u); }
vec4 b(vec2 u){ return (u.x<0.||u.y<0.||u.x>1.||u.y>1.)?vec4(0.):texture(B,u); }
vec2 dv(){ float d=dir; return d<.5?vec2(-1.,0.):d<1.5?vec2(1.,0.):d<2.5?vec2(0.,1.):vec2(0.,-1.); }
vec4 blurA(vec2 u, vec2 k, bool first){ vec4 s=vec4(0.); for(int i=0;i<16;i++){ float f=float(i)/15.-.5; s+= first? a(u+k*f): b(u+k*f);} return s/16.; }
void main(){
  float e=p*p*(3.-2.*p);
  if(kind==0){ o=mix(a(uv),b(uv),e); }
  else if(kind==1){ o= p<.5? a(uv)*(1.-p*2.) : b(uv)*((p-.5)*2.); o.a = p<.5? a(uv).a : b(uv).a; o.rgb=p<.5? a(uv).rgb*(1.-p*2.): b(uv).rgb*((p-.5)*2.); }
  else if(kind==2){ vec4 w=vec4(1.); o= p<.5? mix(a(uv),w,p*2.) : mix(w,b(uv),(p-.5)*2.); }
  else if(kind==3){ float z=1.+e*intensity*1.5; vec4 A1=a((uv-.5)/z+.5); vec4 B1=b((uv-.5)*(1.+(1.-e)*intensity)+.5); o=mix(A1,B1,smoothstep(.35,.65,p)); }
  else if(kind==4){ vec2 d=dv(); o= b(uv - d*(1.-e)); vec4 A1=a(uv); o=mix(A1,o,o.a); if(o.a<.01) o=A1; vec4 nb=b(uv-d*(1.-e)); o=nb.a>0.? nb+A1*(1.-nb.a): A1; }
  else if(kind==5){ vec2 d=dv(); vec4 A1=a(uv+d*e); vec4 B1=b(uv-d*(1.-e)); o=B1+A1*(1.-B1.a); }
  else if(kind==6){ vec2 d=dv(); float c=dot(uv-.5,d)+.5; float edge=mix(-.1,1.1,e); float m=smoothstep(edge-.05*intensity-.001,edge+.05*intensity+.001,1.-c); o=mix(a(uv),b(uv),1.-m); }
  else if(kind==7){ float k=sin(p*3.14159)*.04*intensity; vec4 A1=blurA(uv,vec2(k,0.)*0.,true); vec4 s1=vec4(0.),s2=vec4(0.); for(int i=0;i<12;i++){ vec2 o2=vec2(cos(float(i)*.52),sin(float(i)*.52))*k; s1+=a(uv+o2); s2+=b(uv+o2);} o=mix(s1/12.,s2/12.,e); }
  else if(kind==8){ float t=floor(p*20.); float r=hash(vec2(floor(uv.y*30.),t)); vec2 u=uv+vec2((r-.5)*.15*sin(p*3.14159)*intensity,0.); float s=.02*sin(p*3.14159)*intensity; vec4 A1=vec4(a(u+vec2(s,0.)).r,a(u).g,a(u-vec2(s,0.)).b,a(u).a); vec4 B1=vec4(b(u+vec2(s,0.)).r,b(u).g,b(u-vec2(s,0.)).b,b(u).a); o=mix(A1,B1,step(.5,p+ (r-.5)*.3)); }
  else if(kind==9){ float ang=e*6.2832*(dir>1.5?-1.:1.); float z=1.-sin(p*3.14159)*.6; vec2 c=(uv-.5)*vec2(R.x/R.y,1.); c=mat2(cos(ang),-sin(ang),sin(ang),cos(ang))*c/z; vec2 u=c/vec2(R.x/R.y,1.)+.5; o=p<.5?a(u):b(u); }
  else if(kind==10){ vec2 d=dv(); float k=sin(p*3.14159)*.35*intensity; vec4 s1=vec4(0.),s2=vec4(0.); for(int i=0;i<16;i++){ float f=float(i)/15.-.5; s1+=a(uv+d*e+d*k*f); s2+=b(uv-d*(1.-e)+d*k*f);} s1/=16.; s2/=16.; o= p<.5? s1 : s2; }
  else if(kind==11){ vec4 m=mix(a(uv),b(uv),e); float g=sin(p*3.14159); vec3 leak=vec3(1.,.55,.2)*smoothstep(1.2,0.,length(uv-vec2(1.-p,.3+.4*p)))*g*1.4*intensity + vec3(1.,.2,.6)*smoothstep(.9,0.,length(uv-vec2(p,.9)))*g*.7*intensity; o=vec4(min(m.rgb+leak*m.a,1.),m.a); }
  else if(kind==12){ float n=hash(floor(uv*R/6.)+floor(p*12.)); float burn=smoothstep(p*1.4-.3,p*1.4,uv.x*.7+n*.3+ (1.-uv.y)*.2); vec4 m=mix(b(uv),a(uv),burn); float edge=1.-abs(burn-.5)*2.; o=vec4(min(m.rgb+vec3(1.,.5,.1)*edge*1.5*intensity*m.a,1.),m.a); }
  else if(kind==13){ float ang=e*1.5708; vec2 c=uv-.5; float persp=.3*intensity; if(e<.5){ float s=cos(ang*2.); vec2 u=vec2(c.x/max(s,.001),c.y/(1.-persp*(c.x*sign(c.x))*(1.-s)))+.5; o=a(u)*(.6+.4*s); } else { float s=cos((1.-e)*3.14159); vec2 u=vec2(c.x/max(s,.001),c.y/(1.-persp*abs(c.x)*(1.-s)))+.5; o=b(u)*(.6+.4*s); } }
  else if(kind==14){ float w=e; vec2 c=uv-.5; float sx=1.-w; vec2 ua=vec2((uv.x-1.+sx)/max(sx,1e-3)*1., .5+c.y/(1.-.25*intensity*w*(uv.x)) ); vec2 ub=vec2(uv.x/max(w,1e-3), .5+c.y/(1.-.25*intensity*(1.-w)*(1.-uv.x))); o= uv.x>w ? a(vec2((uv.x-w)/max(1.-w,1e-3), .5+c.y/(1.-.3*intensity*w*(1.-(uv.x-w)/max(1.-w,1e-3))))) : b(vec2(uv.x/max(w,1e-3), .5+c.y/(1.-.3*intensity*(1.-w)*(uv.x/max(w,1e-3))))); }
  else if(kind==15){ float r=length((uv-.5)*vec2(R.x/R.y,1.)); float m=smoothstep(e*1.2-.02,e*1.2,r); o=mix(b(uv),a(uv),m); }
  else o=mix(a(uv),b(uv),e);
}`;

const COPY = `#version 300 es
precision highp float; in vec2 uv; out vec4 o; uniform sampler2D T; uniform vec4 bg; void main(){ vec4 c=texture(T,uv); o=vec4(c.rgb+bg.rgb*(1.-c.a),1.); }`;

export const TRANSITIONS = {
  dissolve: { k: 0, name: 'Cross Dissolve' }, fade: { k: 1, name: 'Fade Through Black' }, dipwhite: { k: 2, name: 'Dip to White' },
  zoom: { k: 3, name: 'Zoom' }, slide: { k: 4, name: 'Slide' }, push: { k: 5, name: 'Push' }, wipe: { k: 6, name: 'Wipe' },
  blur: { k: 7, name: 'Blur' }, glitch: { k: 8, name: 'Glitch' }, spin: { k: 9, name: 'Spin' }, whip: { k: 10, name: 'Whip Pan' },
  lightleak: { k: 11, name: 'Light Leak' }, filmburn: { k: 12, name: 'Film Burn' }, flip3d: { k: 13, name: '3D Flip' }, cube3d: { k: 14, name: '3D Cube' },
  iris: { k: 15, name: 'Iris' },
};
export const BLENDS = { normal: 0, add: 1, multiply: 2, screen: 3, overlay: 4, darken: 5, lighten: 6, difference: 7 };

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, alpha: false, antialias: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.progs = {};
    this.pool = [];
    this.texCache = new Map();
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.white = this.texFrom(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.black = this.texFrom(new Uint8Array([0, 0, 0, 0]), 1, 1);
    this.curveTex = gl.createTexture();
    this.lut3d = new Map();
    this.fullM = [2, 0, 0, 0, 2, 0, -1, -1, 1];
  }
  prog(name, fs) {
    if (this.progs[name]) return this.progs[name];
    const gl = this.gl;
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(o)); return o; };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace('[0]', '')] = gl.getUniformLocation(p, info.name); }
    return (this.progs[name] = { p, u });
  }
  texFrom(data, w, h) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    this.params();
    return t;
  }
  params(filter) {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter || gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter || gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  // upload DOM source (video/img/canvas/bitmap) into a cached texture keyed by key
  upload(key, src, force = true) {
    const gl = this.gl;
    let e = this.texCache.get(key);
    if (!e) { e = { t: gl.createTexture(), w: 0, h: 0, stamp: null }; this.texCache.set(key, e); gl.bindTexture(gl.TEXTURE_2D, e.t); this.params(); }
    if (!force && e.w) return e;
    gl.bindTexture(gl.TEXTURE_2D, e.t);
    if (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap) {
      // WebGL ignores UNPACK_FLIP_Y for ImageBitmap: route through a canvas
      const cv = (this._bmpCv ||= document.createElement('canvas'));
      cv.width = src.width; cv.height = src.height;
      const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height); g.drawImage(src, 0, 0);
      src = cv;
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src); } catch (err) { /* not ready */ }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    e.w = src.videoWidth || src.naturalWidth || src.displayWidth || src.width; e.h = src.videoHeight || src.naturalHeight || src.displayHeight || src.height;
    return e;
  }
  dropTex(key) { const e = this.texCache.get(key); if (e) { this.gl.deleteTexture(e.t); this.texCache.delete(key); } }
  fbo(w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    const i = this.pool.findIndex((f) => f.w === w && f.h === h && !f.used);
    if (i >= 0) { this.pool[i].used = true; return this.pool[i]; }
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.params();
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const f = { fb, t, w, h, used: true };
    this.pool.push(f);
    if (this.pool.length > 60) { const old = this.pool.find((x) => !x.used); if (old) { gl.deleteFramebuffer(old.fb); gl.deleteTexture(old.t); this.pool.splice(this.pool.indexOf(old), 1); } }
    return f;
  }
  free(f) { if (f) f.used = false; }
  releaseAll() { for (const f of this.pool) f.used = false; }
  target(f, clear = true) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f ? f.fb : null);
    gl.viewport(0, 0, f ? f.w : this.canvas.width, f ? f.h : this.canvas.height);
    if (clear) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
  }
  // generic pass
  pass(name, fs, tex, out, uniforms = {}, texs = {}, M) {
    const gl = this.gl;
    const P = this.prog(name, fs);
    this.target(out, true);
    gl.useProgram(P.p);
    gl.disable(gl.BLEND);
    gl.uniformMatrix3fv(P.u.M, false, M || this.fullM);
    let unit = 0;
    const bindT = (uname, t, is3d) => { if (!P.u[uname]) return; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(is3d ? gl.TEXTURE_3D : gl.TEXTURE_2D, t); gl.uniform1i(P.u[uname], unit); unit++; };
    bindT('T', tex);
    for (const [k, v] of Object.entries(texs)) bindT(k, v.t || v, v.is3d);
    if (P.u.R) gl.uniform2f(P.u.R, out ? out.w : this.canvas.width, out ? out.h : this.canvas.height);
    for (const [k, v] of Object.entries(uniforms)) {
      const loc = P.u[k];
      if (!loc) continue;
      if (typeof v === 'number') gl.uniform1f(loc, v);
      else if (v && v.int != null) gl.uniform1i(loc, v.int);
      else if (v.length === 2) gl.uniform2fv(loc, v);
      else if (v.length === 3) gl.uniform3fv(loc, v);
      else if (v.length === 4) gl.uniform4fv(loc, v);
      else gl.uniform3fv(loc, v);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  setCurve(lut) { // lut: Uint8Array 256*4
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    this.params();
  }
  getLut3d(id, lut) {
    if (this.lut3d.has(id)) return this.lut3d.get(id);
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, t);
    const n = lut.size, d = new Uint8Array(n * n * n * 4);
    for (let i = 0; i < n * n * n; i++) { d[i * 4] = lut.data[i * 3] * 255; d[i * 4 + 1] = lut.data[i * 3 + 1] * 255; d[i * 4 + 2] = lut.data[i * 3 + 2] * 255; d[i * 4 + 3] = 255; }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, d);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
    const e = { t, is3d: true, size: n };
    this.lut3d.set(id, e);
    return e;
  }
  color(src, out, c, opt) {
    const curveOn = c.curvesActive;
    if (curveOn) this.setCurve(c.curveLut);
    const texs = { CURVE: this.curveTex, LUT: c.lutTex || { t: this.dummy3d(), is3d: true } };
    this.pass('color', COLOR, src, out, {
      exposure: c.on ? c.exposure : 0, contrast: c.on ? c.contrast / 100 : 0, brightness: c.on ? c.brightness / 100 : 0, saturation: c.on ? c.saturation / 100 : 0,
      vibrance: c.on ? c.vibrance / 100 : 0, temp: c.on ? c.temperature / 100 : 0, tint: c.on ? c.tint / 100 : 0,
      highlights: c.on ? c.highlights / 100 : 0, shadows: c.on ? c.shadows / 100 : 0, whites: c.on ? c.whites / 100 : 0, blacks: c.on ? c.blacks / 100 : 0,
      gam: c.on ? c.gamma : 1, lift: c.on ? c.lift : [0, 0, 0], gammaW: c.on ? c.gammaW : [0, 0, 0], gain: c.on ? c.gain : [0, 0, 0],
      hsl: new Float32Array(c.hsl.flatMap((b) => [b.h, b.s, b.l])), hslOn: c.on && c.hsl.some((b) => b.h || b.s || b.l) ? 1 : 0,
      useCurve: c.on && curveOn ? 1 : 0, useLut: c.on && c.lutTex ? 1 : 0, lutMix: c.lutMix ?? 1, lutSize: c.lutTex?.size || 2,
      flip: [opt.flipH ? 1 : 0, opt.flipV ? 1 : 0], split: opt.split ?? 0,
    }, texs);
  }
  dummy3d() {
    if (this._d3) return this._d3;
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    return (this._d3 = t);
  }
  fx(name, src, out, u, texs) { this.pass('fx_' + name, HEAD + FX[name], src, out, u, texs); }
  place(src, out, M, opacity, crop) {
    this.pass('place', PLACE, src, out, { opacity, crop }, {}, M);
  }
  blend(dst, layer, out, mode) {
    this.pass('blend', BLEND, null, out, { mode: { int: mode } }, { A: dst.t, B: layer.t });
  }
  transition(a, b, out, kind, p, dir, intensity, time) {
    this.pass('trans', TRANS, null, out, { p, dir, intensity, time, kind: { int: kind } }, { A: a.t, B: b.t });
  }
  present(src, bg) {
    this.pass('copy', COPY, src.t, null, { bg });
  }
  readSmall(src, w, h) {
    const tmp = this.fbo(w, h);
    this.pass('copy', COPY, src.t, tmp, { bg: [0, 0, 0, 1] });
    const gl = this.gl, px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    this.free(tmp);
    return px;
  }
}

// matrix helpers (column-major mat3): unit quad (p.y=0 top) -> canvas px (y down) -> NDC
export function mat(cx, cy, w, h, rot, W, H) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const tx = (cx - 0.5 * c * w + 0.5 * s * h) * 2 / W - 1;
  const ty = 1 - (cy - 0.5 * s * w - 0.5 * c * h) * 2 / H;
  return [2 * c * w / W, -2 * s * w / H, 0, -2 * s * h / W, -2 * c * h / H, 0, tx, ty, 1];
}
