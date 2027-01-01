# YAMNet

Google의 YAMNet 분류 모델을 수정 없이 포함합니다. Apache License 2.0 조건은 YAMNet-LICENSE.txt에 있습니다.

- [공식 TensorFlow Lite 모델](https://storage.googleapis.com/audioset/yamnet.tflite)
- [TensorFlow 모델 설명 및 AudioSet 클래스 목록](https://github.com/tensorflow/models/tree/master/research/audioset/yamnet)
- SHA-256 `e193da5676a2fdb7a3702c10fba62aa27d76f64e4534467443811c1a2ff1667d`

입력은 16 kHz 모노 PCM 15,600개 샘플입니다. Singlow는 출력된 521개 점수 중 노래, 합창, 랩 등 보컬에 해당하는 항목을 사용합니다.
