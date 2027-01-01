# Modelos do Escritório 3D

Os bonecos e os móveis da tela `/escritorio` são esculpidos por código e viram dois arquivos em
`public/escritorio`. O navegador só lê esses arquivos; nada daqui roda em produção.

```bash
pip install numpy scipy scikit-image fast-simplification
python bonecos.py ../../public/escritorio/bonecos.glb.gz
python moveis.py ../../public/escritorio/moveis.glb.gz
```

- `esculpir.py`: as ferramentas (formas, união suave, malha, pesos dos ossos e gravação do arquivo).
- `bonecos.py`: cabeças, cabelos, roupas, mãos e o esqueleto. Quem usa o quê está em `cena/aparencia.ts`.
- `moveis.py`: móveis e objetos. A cor de cada material, por tema, está em `cena/materiais.ts`.
