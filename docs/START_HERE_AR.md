# ابدأ من هنا — Pathfinder + RoboRoute Sentinel

هذا الدليل يشرح تشغيل المشروع على ثلاث درجات مستقلة. لا تحتاج إلى تثبيت ROS 2 أو Wokwi لكي تفتح Pathfinder في المتصفح.

## 1) تشغيل Pathfinder وحده

المتطلبات:
- Python 3 لتشغيل خادم ملفات محلي.
- لا يحتاج التطبيق إلى `npm install` أو حزم JavaScript خارجية.

```bash
git clone https://github.com/muhammadibn3bdullah/RoboticsProject.git
cd RoboticsProject
python3 -m http.server 4173
```

افتح `http://localhost:4173` في المتصفح. سيحاول التطبيق فتح **مشهد 3D تفاعلي** افتراضيًا: مستودع ثلاثي الأبعاد، روبوت بعجلات أو درون رباعي المراوح، عوائق بارتفاعاتها، ومسار التخطيط. اسحب لتدوير الكاميرا واستخدم عجلة الماوس للتقريب والإبعاد.

- اضغط `2D GRID` لتحرير الخريطة خلية بخلية ورسم العوائق ونقطتي البداية والهدف.
- اضغط `3D SCENE` للعودة إلى العرض الثلاثي الأبعاد؛ نفس الخريطة والمسار يظهران في العرضين.
- اختر `GROUND ROBOT` أو `QUADROTOR DRONE` ثم اضغط `PLAN NAVIGATION` لمشاهدة المسار.
- العرض ثلاثي الأبعاد يستخدم Three.js محمّلة محليًا داخل `vendor/three/`، فلا يحتاج اتصال إنترنت، لكنه يحتاج متصفحًا يدعم WebGL. عند فشل WebGL يعود التطبيق تلقائيًا إلى خريطة 2D ويشرح السبب؛ التخطيط نفسه لا يعتمد على Three.js.

المشهد 3D عبارة عن Digital Twin بصري بمواد وإضاءة وظلال ونماذج إجرائية للمركبات، وليس عرضًا فوتوغرافيًا أو محركًا فيزيائيًا. المحاكاة الفيزيائية الفعلية تأتي من Gazebo / PX4 في المستويات المتقدمة.

لاستخدام أمر `npm start` بدلًا من أمر Python أعلاه، يلزم Node.js، لكنه ليس مطلوبًا لتشغيل واجهة المتصفح نفسها.

## 2) تشغيل اختبارات المشروع

المتطلبات: Node.js 20 أو أحدث، وPython 3.

```bash
npm run test:all
```

يشغّل هذا الأمر اختبارات JavaScript الخاصة بالتخطيط والتحكم والاستشعار، ثم اختبارات منطق Gateway، وتحويلات جسر ROS 2، وتحويلات جسر PX4. هذه اختبارات وحدات وعقود برمجية؛ لا تشغّل Wokwi أو Gazebo أو PX4 SITL.

## 3) تشغيل RoboRoute Sentinel على Wokwi

للعرض العملي المفصل، استخدم [دليل Wokwi Demo خطوة بخطوة](WOKWI_DEMO_RUNBOOK_AR.md). وللتقديم كمقترح CS412، استخدم [التقرير العربي PDF](RoboRoute_Sentinel_Custom_IoT_Proposal_AR.pdf) أو عدّل نسخة [DOCX](RoboRoute_Sentinel_Custom_IoT_Proposal_AR.docx).

لا توجد حاجة إلى ESP32 حقيقي. كل عقدة هي مشروع Wokwi مستقل يحاكي لوحة ESP32.

أنشئ ثلاثة مشاريع عامة منفصلة من [قالب ESP32 MicroPython على Wokwi](https://wokwi.com/projects/new/micropython-esp32). من مجلد المشروع المقابل انسخ `main.py` و`diagram.json` و`simple.py` إلى محرر Wokwi. مشروع الـGateway يحتاج أيضًا `risk_engine.py`:

| مشروع Wokwi | مجلد المصدر | الوظيفة |
|---|---|---|
| Node A — Obstacle & Occupancy | `integrations/iot_roboroute_sentinel/node_obstacle/` | HC-SR04 + PIR + Emergency Button |
| Node B — Surface & Landing Safety | `integrations/iot_roboroute_sentinel/node_surface/` | Potentiometer لمحاكاة تماسك السطح + مفتاح منطقة هبوط غير آمنة |
| Gateway — Risk Decision Engine | `integrations/iot_roboroute_sentinel/gateway/` | ESP32 مستقل يستقبل قراءات العقدتين، يتحقق منها، يحسب الخطر، ويرسل أوامر المشغلات وخريطة المخاطر |

مكتبة `umqtt.simple` مطلوبة للاتصال بـMQTT، وهي ليست جزءًا من Firmware Wokwi الافتراضي. لا تثبّتها من REPL (تثبيت `mip` يضيع عند كل إعادة تشغيل للمحاكي)؛ بل انسخ الملف الجاهز `simple.py` من مجلد المصدر نفسه كملف مشروع في **كل مشروع من الثلاثة**، بجوار `main.py`. سيبدأ Wokwi ملف `main.py` تلقائيًا عند الضغط على Start. يوضح دليل Wokwi الرسمي أن ESP32 يحاكي Wi-Fi وأن `Wokwi-GUEST` يسمح باتصال إنترنت صادر إلى وسيط MQTT. [ESP32 Wi-Fi guide](https://docs.wokwi.com/guides/esp32-wifi).

### إعداد MQTT

الإعداد التجريبي الحالي:
- Broker للأجهزة: `broker.emqx.io:1883`
- WebSocket للمتصفح: `wss://broker.emqx.io:8084/mqtt`
- Wi-Fi داخل Wokwi: `Wokwi-GUEST` وكلمة مرور فارغة.

**غيّر إعدادات MQTT الافتراضية قبل العرض**:
- غيّر `TOPIC_PREFIX` في ملفات `main.py` الثلاثة، واستخدم القيمة نفسها في لوحة IoT داخل Pathfinder.
- غيّر `CLIENT_ID` في الملفات الثلاثة إلى معرف فريد لكل لوحة، مثل `rrs-team42-zone-a` و`rrs-team42-zone-b` و`rrs-team42-gateway`.
- لا تستخدم بادئة أو Client ID لفريق آخر؛ لأن Client ID المكرر قد يفصل جهازًا متصلًا بالفعل.

### ترتيب التشغيل والعرض

1. افتح المشاريع الثلاثة في ثلاث نوافذ متصفح مستقلة جنبًا إلى جنب (لا علامات تبويب؛ Wokwi يوقف المحاكاة في التبويب غير النشط). ابدأ Gateway أولًا، ثم Node A، ثم Node B.
2. في كل Serial Monitor تأكد من ظهور Wi-Fi/MQTT connected. في Gateway ستظهر `RoboRoute Gateway online` ثم رسائل telemetry و`DECISION`.
3. افتح Pathfinder محليًا. في لوحة `IoT & simulation bridge` اترك عنوان WSS كما هو، واكتب بادئة الفريق نفسها، ثم اضغط `CONNECT MQTT`. انتظر `CONNECTED`.
4. اعرض حالة CLEAR أولًا: اترك المسافة 160 cm، وPIR غير نشط، وزر الطوارئ غير مضغوط، وقيمة Grip أعلى من 35%، ومفتاح الهبوط آمنًا.
5. في Node A غيّر مسافة HC-SR04 إلى نحو 120 cm. سيظهر CAUTION؛ اضغط `APPLY RISK MAP & RE-PLAN` واشرح أن المنطقة لا تزال قابلة للمرور لكن بتكلفة أعلى.
6. غيّر المسافة إلى 30 cm أو فعّل PIR. سيظهر BLOCKED، ويعمل ضوء التحذير والجرس. أعد التخطيط واعرض المسار البديل أو عدم وجود مسار إذا أغلقت المنطقة.
7. في Node B خفّض Grip إلى أقل من 35% ثم أقل من 12%، وجرّب مفتاح `LANDING UNSAFE`. وضّح فرق تأثير الأرض الزلقة على الروبوت ومنع الهبوط على الدرون.
8. اختر `QUADROTOR DRONE` ثم أعد التخطيط؛ يمكنه عبور بعض نطاقات الخطر المنخفضة إذا كان ارتفاع الرحلة آمنًا، لكنه لا يهبط في نطاق هبوط محظور.
9. أرسل من مربع Browser → Gateway command الأمر `{"command":"set_mode","value":"CAUTIOUS"}` ثم `{"command":"set_mode","value":"PAUSE"}`.
10. أوقف إحدى العقد لأكثر من خمس ثوانٍ؛ ستتحول إلى UNKNOWN ويطبق النظام سياسة fail-closed. أعد تشغيلها لعرض قبول Session ID جديد.

يجب أن تظل العقدتان والـGateway تعمل بالتوازي أثناء العرض؛ لا يوجد Gateway افتراضي داخل واجهة Pathfinder يحل محل مشروع ESP32 المستقل.

### روابط Wokwi

بعد حفظ كل مشروع وجعله قابلًا للمشاركة، انسخ رابط المشاركة الحقيقي إلى `WOKWI_LINKS_TO_FILL.txt`. لا يخلق GitHub روابط Wokwi تلقائيًا؛ روابط المشاريع تُنشأ من حساب Wokwi الذي يحفظ المشاريع.

### تنبيه أمان

`broker.emqx.io` وسيط عام وغير مشفر في هذا الإعداد التعليمي. بادئة MQTT الفريدة والتحقق من الرسائل يقللان أخطاء التداخل، لكنهما لا يقدمان مصادقة أو سرية. لا ترسل أسرارًا أو بيانات شخصية عبره. في النشر الحقيقي استخدم وسيطًا خاصًا مع TLS وحسابات منفصلة وACL لكل Topic.

## 4) تشغيل محاكاة الروبوت الأرضي — ROS 2 + Nav2 + Gazebo

هذا مسار متقدم اختياري، وليس مطلوبًا لفتح Pathfinder أو لتشغيل Wokwi. البيئة الموصى بها في ملفات التكامل هي Ubuntu 24.04 + ROS 2 Jazzy + Gazebo Harmonic، مع Nav2 و`ros_gz` وأدوات `colcon` و`rosdep`.

اتبع `integrations/ros2_ground/README.md` لتجهيز Workspace وبناء الحزم. يلزم أيضًا إعداد خريطة/Localization وTF وOdometry وNav2 controller/planner وضبط الـCostmap على أبعاد وأصل خريطة Pathfinder. طبقة C++ المخصصة للـCostmap تحتاج إلى البناء والاختبار داخل بيئة ROS 2 الفعلية.

## 5) تشغيل محاكاة الدرون — PX4 SITL + Gazebo

هذا المسار متقدم واختياري أيضًا. تحتاج Ubuntu وROS 2، وPX4-Autopilot، ونسخة `px4_msgs` متوافقة مع إصدار PX4، وMicro XRCE-DDS Agent، وGazebo.

ابدأ دائمًا بوضع Dry-run:

```bash
make px4_sitl gz_x500
MicroXRCEAgent udp4 -p 8888
ros2 launch pathfinder_px4_bridge bridge.launch.py
```

الأمر الأول يُشغّل من مجلد PX4-Autopilot، والأمر الثاني في Terminal آخر، والثالث بعد بناء Workspace الخاص بجسر Pathfinder. لا تفعّل Offboard إلا في SITL قابل للتخلص منه وبعد قراءة `integrations/px4_drone/README.md`؛ هذا الجسر غير مختبر على طائرة حقيقية ولا يجوز استخدامه لقيادتها.

## ما الذي يعمل وما الذي يحتاج إثباتًا خارجيًا؟

- Pathfinder في المتصفح: يعمل محليًا ويمكن اختباره دون Wokwi أو ROS 2.
- منطق Gateway وواجهات التحويل: له اختبارات وحدات محلية.
- Wokwi: مجلدات المصدر والمخططات جاهزة للاستيراد؛ يجب إنشاء المشاريع الثلاثة وتشغيلها وتسجيل النتائج الفعلية وإضافة روابطها.
- ROS 2/Nav2/Gazebo وPX4 SITL: ملفات التكامل موجودة، لكن يجب بناء الحزم وتشغيل المحاكيات في بيئة Ubuntu المستهدفة قبل اعتبار التكامل الفيزيائي مثبتًا.
- AirSim: مواصفة مستقبلية فقط، وليس Backend منفذًا.

## كيف يشغّله شخص آخر؟

1. ينسخ المستودع من GitHub أو ينزّل ZIP.
2. يشغّل Pathfinder محليًا بالأمر الموجود في القسم الأول.
3. إذا كانت روابط Wokwi العامة قد أضيفت، يفتح الروابط الثلاثة ويضغط Start. وإلا ينشئ مشاريعه الخاصة من مجلدات المصدر كما في القسم الثالث.
4. يستخدم بادئة MQTT فريدة خاصة به كي لا يتداخل مع تجارب الآخرين.
5. يثبت ROS 2/Gazebo/PX4 فقط إذا أراد تشغيل طبقة المحاكاة الفيزيائية؛ ليست متطلبات لتشغيل Pathfinder أو اختبار IoT وحدهما.
